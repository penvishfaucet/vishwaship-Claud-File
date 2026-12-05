import "server-only";
import { and, desc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { METHOD_LABEL, rechargeStatus } from "@/lib/recharge";
import { stripTax, type PricedQuote } from "@/server/pricing/engine";

/**
 * Wallet passbook: every posted wallet entry (recharges, shipment charges, refunds, adjustments) plus recharges that
 * did NOT credit the wallet (pending / failed / cancelled …), in one chronological list. Uncredited recharges carry
 * their status and never count as money in the wallet.
 */
export type PassbookType = "recharge" | "shipment" | "refund" | "adjustment" | "other";
export const PASSBOOK_TYPES: Array<{ key: PassbookType | "all"; label: string }> = [
  { key: "all", label: "All transactions" }, { key: "recharge", label: "Recharges" }, { key: "shipment", label: "Shipment charges" },
  { key: "refund", label: "Refunds" }, { key: "adjustment", label: "Adjustments" }, { key: "other", label: "Other" },
];
export type PassbookItem = {
  id: string; at: Date; type: PassbookType; title: string;
  /** credit = money in, debit = money out, none = recorded but not credited (e.g. a failed recharge) */
  direction: "credit" | "debit" | "none"; amountPaise: number;
  status: string; statusChip: string; description: string;
  reference: string | null; orderId: string | null; orderNumber: string | null; awb: string | null; rechargeId: string | null;
  balanceAfterPaise: number | null;
  /** Plain-language reason: what this entry is and why the wallet moved. */
  reason: string;
  /** How the amount is made up (pre-GST lines, GST, total). Empty when no breakdown is recorded. */
  breakdown: Array<{ label: string; paise: number }>;
};

const kg = (g: number | null | undefined) => (g == null ? "—" : `${(g / 1000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} kg`);
/** Extra amount charged including 18% GST → before GST + GST + total. */
const gstSplit = (amount: number, label: string) => { const pre = stripTax(amount, 1800); return [{ label, paise: pre }, { label: "GST 18%", paise: amount - pre }, { label: "Total", paise: amount }]; };

const KIND: Record<string, { type: PassbookType; title: string }> = {
  recharge_credit: { type: "recharge", title: "Wallet Recharge" },
  reserve_settle: { type: "shipment", title: "Shipment Charge" },
  weight_charge: { type: "shipment", title: "Weight Charge" },
  rto_charge: { type: "shipment", title: "RTO Charge" },
  rto_credit: { type: "refund", title: "RTO Charge Reduced" },
  refund_credit: { type: "refund", title: "Refund" },
  weight_reversal: { type: "refund", title: "Weight Charge Reversed" },
  refund_debit: { type: "refund", title: "Refund Reversal" },
  adjustment_credit: { type: "adjustment", title: "Adjustment (credit)" },
  adjustment_debit: { type: "adjustment", title: "Adjustment (debit)" },
  credits_purchase: { type: "other", title: "Notification Credits" },
  store_plan: { type: "other", title: "Online Store Plan" },
  store_fee: { type: "other", title: "Online Store Fee (delivered order)" },
  store_deposit: { type: "other", title: "Managed Ads Security Deposit" },
  store_deposit_refund: { type: "refund", title: "Security Deposit Refund" },
  cod_offset: { type: "recharge", title: "Dues Paid from COD" },
  cod_offset_reversal: { type: "recharge", title: "Dues Paid from COD (reversed)" },
};

export async function passbookHistory(orgId: string, o: { from: Date; to: Date; type?: PassbookType | "all"; limit?: number }): Promise<PassbookItem[]> {
  const db = await getDb();
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const entries = w ? await db.select().from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.walletId, w.id), ne(schema.ledgerEntries.amountPaise, 0), gte(schema.ledgerEntries.createdAt, o.from), lte(schema.ledgerEntries.createdAt, o.to)))
    .orderBy(desc(schema.ledgerEntries.createdAt)).limit(o.limit ?? 1000) : [];
  // references behind each entry: shipment → order + AWB, order, recharge → payment reference
  const disputeIds = entries.filter((e) => e.refType === "weight_dispute" && e.refId).map((e) => e.refId!);
  const disputes = disputeIds.length ? await db.select().from(schema.weightDisputes).where(and(eq(schema.weightDisputes.orgId, orgId), inArray(schema.weightDisputes.id, disputeIds))) : [];
  const shipIds = [...new Set([...entries.filter((e) => e.refType === "shipment" && e.refId).map((e) => e.refId!), ...disputes.map((d) => d.shipmentId)])];
  const ships = shipIds.length ? await db.select({ id: schema.shipments.id, awb: schema.shipments.awb, lr: schema.shipments.lrNumber, orderId: schema.orders.id, orderNumber: schema.orders.orderNumber,
    carrier: schema.shipments.carrierName, service: schema.shipments.serviceName, grams: schema.shipments.chargeableWeightGrams, quoteId: schema.shipments.quoteId })
    .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(and(eq(schema.shipments.orgId, orgId), inArray(schema.shipments.id, shipIds))) : [];
  const quoteIds = [...new Set(ships.map((x) => x.quoteId))];
  const quotes = quoteIds.length ? await db.select({ id: schema.quotes.id, priced: schema.quotes.priced }).from(schema.quotes).where(inArray(schema.quotes.id, quoteIds)) : [];
  const orderIds = entries.filter((e) => e.refType === "order" && e.refId).map((e) => e.refId!);
  const orders = orderIds.length ? await db.select({ id: schema.orders.id, orderNumber: schema.orders.orderNumber }).from(schema.orders).where(and(eq(schema.orders.orgId, orgId), inArray(schema.orders.id, orderIds))) : [];
  const rechargeIds = entries.filter((e) => e.refType === "recharge" && e.refId).map((e) => e.refId!);
  const allRecharges = await db.select().from(schema.recharges).where(and(eq(schema.recharges.orgId, orgId), gte(schema.recharges.createdAt, o.from), lte(schema.recharges.createdAt, o.to)));
  const linked = rechargeIds.length ? await db.select().from(schema.recharges).where(and(eq(schema.recharges.orgId, orgId), inArray(schema.recharges.id, rechargeIds))) : [];
  const rcById = new Map([...allRecharges, ...linked].map((r) => [r.id, r]));
  const payRef = (r: typeof schema.recharges.$inferSelect | undefined) => r ? r.razorpayPaymentId ?? r.providerPaymentId ?? r.utr ?? r.requestNumber ?? r.razorpayOrderId ?? null : null;

  const items: PassbookItem[] = entries.map((e) => {
    const k = KIND[e.kind] ?? { type: "other" as const, title: e.kind.replace(/_/g, " ") };
    const wd = e.refType === "weight_dispute" ? disputes.find((x) => x.id === e.refId) : undefined;
    const sh = e.refType === "shipment" ? ships.find((x) => x.id === e.refId) : wd ? ships.find((x) => x.id === wd.shipmentId) : undefined;
    const od = e.refType === "order" ? orders.find((x) => x.id === e.refId) : undefined;
    const rc = e.refType === "recharge" ? rcById.get(e.refId ?? "") : undefined;
    const amount = Math.abs(e.amountPaise);
    const { reason, breakdown } = explain(e.kind, amount, e.memo, { sh, wd, priced: quotes.find((q) => q.id === sh?.quoteId)?.priced as PricedQuote | undefined, rc });
    return {
      id: e.id, at: e.createdAt, type: k.type, title: k.title, direction: e.amountPaise > 0 ? "credit" : "debit", amountPaise: amount,
      status: "Successful", statusChip: "c-active", description: e.memo ?? k.title, reason, breakdown,
      // a staff adjustment's reference is the staff user's id: never shown (the reason says it was the Vishwaship team)
      reference: rc ? payRef(rc) : e.refType && e.refType !== "staff" && !sh && !od ? e.refId : null, orderId: sh?.orderId ?? od?.id ?? null, orderNumber: sh?.orderNumber ?? od?.orderNumber ?? null, awb: sh?.awb ?? null,
      rechargeId: rc?.id ?? null, balanceAfterPaise: e.balanceAfterPaise,
    };
  });
  // recharges that did not (or not yet) credit the wallet: shown with their status, never as a credit
  for (const r of allRecharges) {
    if (r.status === "credited") continue;
    const st = rechargeStatus(r.status);
    items.push({
      id: `rc_${r.id}`, at: r.createdAt, type: "recharge", title: "Wallet Recharge", direction: "none", amountPaise: r.amountPaise,
      status: st.label, statusChip: st.chip, description: `${METHOD_LABEL[r.method] ?? r.method} recharge — not credited${r.status === "payment_pending" || r.status === "pending_verification" ? " yet" : ""}`,
      reference: payRef(r), orderId: null, orderNumber: null, awb: null, rechargeId: r.id, balanceAfterPaise: null,
      reason: r.status === "payment_pending" || r.status === "pending_verification"
        ? "This recharge has not reached your wallet yet. Nothing has been added or used; the balance changes only once it is credited."
        : "This recharge did not reach your wallet. Nothing was added or used from it.",
      breakdown: [],
    });
  }
  const typed = o.type && o.type !== "all" ? items.filter((i) => i.type === o.type) : items;
  return typed.sort((a, b) => +b.at - +a.at);
}

type Ship = { awb: string | null; lr: string | null; orderNumber: string; carrier: string; service: string; grams: number };
type Dispute = typeof schema.weightDisputes.$inferSelect;

/** Why the wallet moved, in plain words, and how the amount is made up — from what was recorded when it happened. */
export function explain(kind: string, amount: number, memo: string | null, x: { sh?: Ship; wd?: Dispute; priced?: PricedQuote; rc?: typeof schema.recharges.$inferSelect }): { reason: string; breakdown: Array<{ label: string; paise: number }> } {
  const { sh, wd, priced: p } = x;
  const ref = sh ? `order ${sh.orderNumber}${sh.awb ? ` (AWB ${sh.awb})` : sh.lr ? ` (LR ${sh.lr})` : ""}` : "";
  switch (kind) {
    case "recharge_credit": return { reason: `Money you added to your wallet${x.rc ? ` by ${METHOD_LABEL[x.rc.method] ?? x.rc.method}` : ""}.`, breakdown: [] };
    case "reserve_settle": {
      const reason = sh ? `Shipping charge for ${ref}: ${sh.carrier} ${sh.service}, chargeable weight ${kg(sh.grams)}. The amount was held when you booked and charged once the courier accepted the shipment.` : "Shipping charge for a shipment you booked.";
      // the price saved at booking, only when it is exactly what was charged
      if (p && p.total === amount) return { reason, breakdown: [...p.lines.filter((l) => l.sellPreTax).map((l) => ({ label: l.label, paise: l.sellPreTax })), { label: `GST ${p.gstBps / 100}%`, paise: p.gst }, { label: "Total", paise: p.total }] };
      return { reason, breakdown: [] };
    }
    case "weight_charge": {
      if (!wd) return { reason: "Extra charge because the courier's weight was higher than the weight booked.", breakdown: gstSplit(amount, "Extra weight charge") };
      const booked = wd.bookedChargeableGrams ?? wd.declaredGrams;
      const revised = /revised/i.test(memo ?? "");
      return {
        reason: `${revised ? "The courier revised the weight again" : "The courier weighed this parcel"} at ${kg(wd.carrierGrams)}; you booked ${kg(booked)}${ref ? ` for ${ref}` : ""}. The extra weight is charged at your booking rate plus GST${revised ? "; this entry is only the difference over what was charged before" : ""}.`,
        breakdown: gstSplit(amount, revised ? "Further weight charge" : "Extra weight charge"),
      };
    }
    case "weight_reversal": return { reason: `Weight charge returned to your wallet${ref ? ` for ${ref}` : ""}: ${(memo ?? "").replace(/^Weight discrepancy refunded\s*[—-]\s*/, "") || "dispute accepted"}.`, breakdown: [] };
    case "rto_charge": return { reason: `The parcel${ref ? ` (${ref})` : ""} is being returned to you (RTO); the courier charges freight for the return.`, breakdown: gstSplit(amount, "Return (RTO) freight") };
    case "rto_credit": return { reason: `The RTO charge${ref ? ` for ${ref}` : ""} was lowered; the difference is returned to your wallet.`, breakdown: [] };
    case "refund_credit": return { reason: `${ref ? `The shipment ${ref}` : "A shipment"} was cancelled; its shipping charge was returned to your wallet.`, breakdown: [] };
    case "refund_debit": return { reason: "A refund given earlier was reversed.", breakdown: [] };
    case "adjustment_credit": case "adjustment_debit": return { reason: `${kind === "adjustment_credit" ? "Added" : "Deducted"} by the Vishwaship team: ${(memo ?? "").replace(/^Adjustment:\s*/, "") || "manual correction"}.`, breakdown: [] };
    case "credits_purchase": return { reason: "Notification credits bought (WhatsApp / SMS / e-mail updates to your buyers).", breakdown: gstSplit(amount, "Notification credits") };
    case "store_plan": return { reason: "Online Store plan fee.", breakdown: gstSplit(amount, "Plan fee") };
    case "store_fee": return { reason: "Online Store fee for an order delivered through your store.", breakdown: [] };
    case "store_deposit": return { reason: "Refundable security deposit for Managed Meta Ads.", breakdown: [] };
    case "store_deposit_refund": return { reason: "Your Managed Meta Ads security deposit returned to your wallet.", breakdown: [] };
    case "cod_offset": return { reason: "Your wallet was below zero; the amount due was paid from your COD payout instead of a recharge.", breakdown: [] };
    case "cod_offset_reversal": return { reason: "A COD payout was cancelled, so the dues it had paid are owed again.", breakdown: [] };
    default: return { reason: memo ?? kind.replace(/_/g, " "), breakdown: [] };
  }
}
