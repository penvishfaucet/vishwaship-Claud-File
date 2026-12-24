import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { issueAutoNote } from "@/server/billing";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { credit, debit } from "@/server/ledger/wallet";
import { formatINR } from "@/lib/money";
import { newId } from "@/server/util/ids";

const tell = async (d: { id: string; orgId: string }, title: string) =>
  (await getDb()).insert(schema.inAppAlerts).values({ id: newId("al"), orgId: d.orgId, kind: "wallet", href: `/portal/tools/weight-discrepancy/?id=${d.id}`, title: title.slice(0, 200) }).catch(() => null);

/**
 * charge: posts the validated discrepancy exactly once (ledger key wd-charge:<id>) + debit note.
 * actorUserId null = system (debited automatically as soon as the courier's weight charge is known).
 * waive after charge: compensating credit (wd-waive:<id>) + credit note. Both notes are idempotent.
 */
export async function resolveWeightDispute(id: string, op: "charge" | "waive", actorUserId: string | null, opts: { /** debit, but the dispute goes on */ keepDisputed?: boolean } = {}): Promise<{ ok: boolean; message: string }> {
  const db = await getDb();
  const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, id));
  if (!d) return { ok: false, message: "Dispute not found" };
  // FoD (nothing charged to the wallet): "charge" = the courier weight stands (receiver pays it at delivery).
  if (op === "charge" && !(d.chargePaise > 0)) {
    if (!["open", "disputed"].includes(d.status)) return { ok: false, message: `Cannot close a discrepancy that is ${d.status}` };
    await db.update(schema.weightDisputes).set({ status: "accepted", resolution: d.status === "disputed" ? "Dispute reviewed — courier weight upheld; the receiver pays the updated freight at delivery (FoD)" : "FoD — the receiver pays the updated freight at delivery. No wallet charge." }).where(eq(schema.weightDisputes.id, id));
    await audit({ actorUserId, actorKind: actorUserId ? "staff" : "system", orgId: d.orgId, action: "weight_dispute.uphold_fod", targetType: "weight_dispute", targetId: id });
    return { ok: true, message: "Courier weight upheld (FoD — no wallet charge)" };
  }
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, d.orgId));
  if (op === "charge" && ["open", "accepted", "disputed"].includes(d.status)) {
    // passbook line the client and Admin both see: AWB, order, client, booked → courier weight
    const [info] = await db.select({ awb: schema.shipments.awb, lr: schema.shipments.lrNumber, order: schema.orders.orderNumber, client: schema.orgs.businessName })
      .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
      .where(eq(schema.shipments.id, d.shipmentId));
    const kg = (g: number) => `${(g / 1000).toFixed(2)} kg`;
    const memo = `Weight discrepancy · AWB ${info?.awb ?? info?.lr ?? "—"} · order ${info?.order ?? "—"} · ${info?.client ?? ""} · booked ${kg(d.declaredGrams)} → courier ${kg(d.carrierGrams)}`.slice(0, 250);
    await withLedger((st) => debit(st, { walletId: w.id, amount: d.chargePaise, kind: "weight_charge", idempotencyKey: `wd-charge:${id}`, refType: "weight_dispute", refId: id, memo, allowNegative: true }));
    const already = !!d.chargedAt; // debited when it was raised; a reviewed dispute only changes the status
    // a dispute raised in this very moment is kept
    if (opts.keepDisputed && d.status === "disputed") await db.update(schema.weightDisputes).set({ chargedAt: d.chargedAt ?? new Date() }).where(eq(schema.weightDisputes.id, id));
    else await db.update(schema.weightDisputes).set({ status: sql`case when ${schema.weightDisputes.status} = ${d.status} then 'charged' else ${schema.weightDisputes.status} end`, chargedAt: d.chargedAt ?? new Date(), resolution: d.status === "disputed" ? "Dispute reviewed — courier weight upheld" + (already ? " (amount stays debited)" : "") : actorUserId ? "Charged per courier re-weigh" : "Debited automatically per courier re-weigh" }).where(eq(schema.weightDisputes.id, id));
    await issueAutoNote({ orgId: d.orgId, kind: "debit_note", totalPaise: d.chargePaise, reason: "Weight discrepancy — carrier-measured weight higher than booked", refType: "dispute", refId: id, actor: actorUserId ?? undefined });
    if (d.status === "disputed" && !opts.keepDisputed) await tell(d, `Weight dispute on ${info?.order ?? "your order"} (AWB ${info?.awb ?? info?.lr ?? "—"}): the courier's weight stands. ${formatINR(d.chargePaise)} ${already ? "stays debited" : "was debited from your wallet"}.`);
  } else if (op === "waive" && d.status !== "waived") {
    // debited already (at once when raised, or after review): refund it
    if (d.status === "charged" || d.chargedAt) {
      await withLedger((st) => credit(st, { walletId: w.id, amount: d.chargePaise, kind: "weight_reversal", idempotencyKey: `wd-waive:${id}`, refType: "weight_dispute", refId: id, memo: "Weight discrepancy refunded — dispute accepted" }));
      await issueAutoNote({ orgId: d.orgId, kind: "credit_note", totalPaise: d.chargePaise, reason: "Weight discrepancy waived — charge reversed", refType: "dispute", refId: id, actor: actorUserId ?? undefined });
      const [sh] = await db.select({ awb: schema.shipments.awb, lr: schema.shipments.lrNumber }).from(schema.shipments).where(eq(schema.shipments.id, d.shipmentId));
      await tell(d, `${formatINR(d.chargePaise)} refunded to your wallet: the weight charge on AWB ${sh?.awb ?? sh?.lr ?? "—"} was taken back.`);
    }
    await db.update(schema.weightDisputes).set({ status: "waived", resolution: d.status === "disputed" ? "Dispute accepted — no charge" : "Waived after review" }).where(eq(schema.weightDisputes.id, id));
    // no more reminders to the courier about it
    const thread = (d.calc as { disputeEsc?: string } | null)?.disputeEsc;
    if (thread) await db.update(schema.partnerEscalations).set({ status: "resolved", nextFollowUpAt: null, updatedAt: new Date() }).where(and(eq(schema.partnerEscalations.id, thread), eq(schema.partnerEscalations.issueType, "weight_dispute"), inArray(schema.partnerEscalations.status, ["awaiting_reply", "replied"])));
    // FoD: the courier accepted the dispute, so the receiver pays the original freight again.
    const c = d.calc as { fod?: boolean; receiverBeforePaise?: number; receiverAfterPaise?: number } | null;
    if (c?.fod && c.receiverBeforePaise != null) {
      const [sh] = await db.select({ r: schema.shipments.receiverFreightPaise }).from(schema.shipments).where(eq(schema.shipments.id, d.shipmentId));
      if (sh && sh.r === c.receiverAfterPaise) await db.update(schema.shipments).set({ receiverFreightPaise: c.receiverBeforePaise }).where(eq(schema.shipments.id, d.shipmentId));
    }
  } else return { ok: false, message: `Cannot ${op} a dispute that is ${d.status}` };
  await audit({ actorUserId, actorKind: actorUserId ? "staff" : "system", orgId: d.orgId, action: `weight_dispute.${op}`, targetType: "weight_dispute", targetId: id });
  return { ok: true, message: op === "charge" ? "Charged and debit note issued" : "Waived" };
}
