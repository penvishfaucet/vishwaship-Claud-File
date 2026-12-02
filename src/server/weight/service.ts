import "server-only";
import { and, eq, inArray, lte, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { parseCsv } from "@/server/orders/bulk";
import { formatINR, pctOf } from "@/lib/money";
import { newId } from "@/server/util/ids";
import { computeWeightCharge, type PricedSnapshot, type WeightCalc } from "./calc";

const APP_URL = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");

/** Days the client has to dispute before the charge is debited automatically. */
export const DISPUTE_WINDOW_DAYS = 7;
export const MAX_IMPORT_ROWS = 2000;

export type RaiseOutcome =
  | { status: "created"; disputeId: string; chargePaise: number; receiverExtraPaise: number; calc: WeightCalc }
  | { status: "exists" | "no_extra" | "not_found" | "no_quote"; message: string };

type Shipment = typeof schema.shipments.$inferSelect;

/**
 * What the extra weight costs whom (owner, confirmed again 2026-12-01).
 *  - Sender pays (prepaid / COD): the client's wallet is charged the whole difference (calc.chargePaise), at once.
 *  - FoD (freight on delivery): NEVER a wallet charge. The receiver pays the higher freight at delivery — the courier's
 *    own freight (+GST), or the whole difference when FoD is at the Vishwaship rate. The client is only informed
 *    (portal, order page, alert + email: freight before → after and why).
 */
export function splitForPayer(calc: WeightCalc, freightPayer: string, basis: string | undefined) {
  if (freightPayer !== "receiver") return { walletCharge: calc.chargePaise, receiverExtra: 0 };
  if (basis === "vishwaship_rate") return { walletCharge: 0, receiverExtra: calc.chargePaise };
  const recv = (x: WeightCalc["before"]) => Math.min(x.total, x.costPreTax + pctOf(x.costPreTax, calc.gstBps));
  return { walletCharge: 0, receiverExtra: recv(calc.after) - recv(calc.before) };
}

/**
 * Auto-debit safety: a courier weight more than this many times the booked weight is almost certainly a data error
 * (wrong unit, wrong AWB). Such a discrepancy is raised but waits for Admin instead of being debited at once.
 */
export const AUTO_CHARGE_MAX_RATIO = 5;

async function evaluate(sh: Shipment, carrierGrams: number, courierExtraPaise: number | null | undefined) {
  const db = await getDb();
  const [q] = await db.select({ priced: schema.quotes.priced }).from(schema.quotes).where(eq(schema.quotes.id, sh.quoteId));
  if (!q) return { status: "no_quote" as const, message: "Booking quote not found — cannot re-rate" };
  const priced = q.priced as PricedSnapshot & { payer?: { basis?: string } };
  const calc = computeWeightCharge({ priced, bookedGrams: sh.chargeableWeightGrams, revisedGrams: carrierGrams, courierExtraPreTax: courierExtraPaise });
  if (!calc) return { status: "no_extra" as const, message: `Courier weight ${(carrierGrams / 1000).toFixed(2)} kg is not above the booked ${(sh.chargeableWeightGrams / 1000).toFixed(2)} kg` };
  const [dup] = await db.select({ id: schema.weightDisputes.id, status: schema.weightDisputes.status }).from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, sh.id)).limit(1);
  if (dup) return { status: "exists" as const, message: `A weight discrepancy already exists for this shipment (${dup.status})` };
  return { status: "ok" as const, calc, ...splitForPayer(calc, sh.freightPayer, priced.payer?.basis) };
}

/**
 * The courier reported a charged weight for a shipment. Always stores it on the shipment; when it is above the
 * booked chargeable weight (or the courier states an extra amount) and no discrepancy exists yet, a weight
 * discrepancy is raised and the extra (same margin as at booking + GST) is debited from the client's wallet at once —
 * the wallet may go negative. FoD: nothing is debited; the receiver's freight is updated and the client is informed. The client is told in the portal, the passbook and by email, and can dispute within
 * 7 days with photos; if the courier accepts, the amount is refunded (waive → reversal). A weight more than
 * AUTO_CHARGE_MAX_RATIO × the booked weight is not debited automatically: it waits for Admin.
 */
export async function raiseWeightDiscrepancy(a: { shipmentId: string; carrierGrams: number; courierExtraPaise?: number | null; source: "csv" | "api" | "manual"; evidence?: Array<Record<string, unknown>>; actorUserId?: string | null; deadlineAt?: Date }): Promise<RaiseOutcome> {
  const db = await getDb();
  const grams = Math.round(a.carrierGrams);
  const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, a.shipmentId));
  if (!sh) return { status: "not_found", message: "Shipment not found" };
  if (!(grams > 0)) return { status: "no_extra", message: "No courier weight" };
  if (sh.carrierWeightGrams !== grams) await db.update(schema.shipments).set({ carrierWeightGrams: grams }).where(eq(schema.shipments.id, sh.id));
  const r = await evaluate(sh, grams, a.courierExtraPaise);
  if (r.status !== "ok") return r;
  const id = newId("wd");
  const fod = sh.freightPayer === "receiver";
  const autoCharge = r.walletCharge > 0 && grams <= sh.chargeableWeightGrams * AUTO_CHARGE_MAX_RATIO;
  const label = a.source === "csv" ? "Courier weight report" : a.source === "api" ? "Courier re-weigh (tracking)" : "Courier re-weigh";
  const deadline = a.deadlineAt ?? new Date(Date.now() + DISPUTE_WINDOW_DAYS * 86400_000);
  const recvAfter = sh.receiverFreightPaise + r.receiverExtra;
  await db.insert(schema.weightDisputes).values({
    id, orgId: sh.orgId, shipmentId: sh.id, declaredGrams: sh.chargeableWeightGrams, carrierGrams: grams, revisedChargeableGrams: grams,
    bookedChargeableGrams: sh.chargeableWeightGrams, chargePaise: r.walletCharge, courierExtraPaise: a.courierExtraPaise ?? null,
    calc: { ...r.calc, walletChargePaise: r.walletCharge, ...(fod ? { fod: true, receiverExtraPaise: r.receiverExtra, receiverBeforePaise: sh.receiverFreightPaise, receiverAfterPaise: recvAfter } : {}) },
    evidence: a.evidence?.length ? a.evidence : [{ kind: "courier", label: `${label}: ${(grams / 1000).toFixed(2)} kg` }],
    deadlineAt: deadline, source: a.source,
  });
  if (fod && r.receiverExtra > 0) await db.update(schema.shipments).set({ receiverFreightPaise: recvAfter }).where(eq(schema.shipments.id, sh.id));
  if (autoCharge) {
    const { resolveWeightDispute } = await import("@/server/admin/disputes");
    await resolveWeightDispute(id, "charge", null);
  }

  const kgs = (g: number) => `${(g / 1000).toFixed(2)} kg`;
  const due = deadline.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const receiverLine = fod && r.receiverExtra > 0 ? `Freight on delivery (FoD): the receiver pays the courier at delivery. Because the courier weighed ${kgs(grams)} instead of the booked ${kgs(sh.chargeableWeightGrams)}, the freight to be collected from the receiver goes from ${formatINR(sh.receiverFreightPaise)} to ${formatINR(recvAfter)} (incl. GST).` : "";
  const walletLine = r.walletCharge > 0
    ? (autoCharge
      ? `Extra shipping charge: ${formatINR(r.walletCharge)} (incl. GST) — the same rate you booked at, for the courier's weight, minus what you already paid. It has been debited from your Vishwaship wallet (shown in your passbook against AWB ${sh.awb ?? ""}).`
      : `Extra shipping charge: ${formatINR(r.walletCharge)} (incl. GST). Vishwaship is checking the courier's weight before it is debited.`) + `

If you believe the courier weight is wrong, raise a dispute with photos of the packed box (on a weighing scale, with dimensions) before ${due} using the button below. If the courier accepts your dispute, the amount is refunded to your wallet.`
    : fod ? `Nothing is charged to your Vishwaship wallet — on FoD the receiver pays the updated freight at delivery, and the courier informs the receiver. This message is for your information, so you can let your customer know.\n\nIf you believe the courier weight is wrong, raise a dispute with photos of the packed box (on a weighing scale, with dimensions) before ${due} using the button below, and we will take it up with the courier.` : "No extra amount will be debited from your wallet.";
  const [org0] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, sh.orgId));
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: sh.orgId, kind: "wallet", href: `/portal/tools/weight-discrepancy/?id=${id}`,
    title: `Weight discrepancy${sh.awb ? ` on AWB ${sh.awb}` : ""}: courier weight ${kgs(grams)} vs booked ${kgs(sh.chargeableWeightGrams)}.${fod && r.receiverExtra > 0 ? ` FoD: receiver pays ${formatINR(recvAfter)} at delivery (was ${formatINR(sh.receiverFreightPaise)}); nothing debited from you.` : ""}${r.walletCharge > 0 ? (autoCharge ? ` ${formatINR(r.walletCharge)} debited from your wallet.` : ` ${formatINR(r.walletCharge)} extra charge pending review.`) : ""} Dispute by ${due} if wrong.`.slice(0, 200) });
  await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "weight_discrepancy", href: "/admin/disputes/", perm: "shipments.read",
    title: `Weight discrepancy ${org0?.name ?? ""}${sh.lrNumber ?? sh.awb ? ` · AWB ${sh.lrNumber ?? sh.awb}` : ""}: ${kgs(sh.chargeableWeightGrams)} → ${kgs(grams)}${r.walletCharge > 0 ? (autoCharge ? ` · ${formatINR(r.walletCharge)} debited` : ` · ${formatINR(r.walletCharge)} NOT debited — weight over ${AUTO_CHARGE_MAX_RATIO}× booked, check it`) : ""}${fod ? " (FoD — receiver pays, nothing debited)" : ""}`.slice(0, 200) });
  try {
    const { clientEmail } = await import("@/server/client-email");
    const to = await clientEmail(sh.orgId);
    if (to) {
      const [o] = await db.select({ orderNumber: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, sh.orderId));
      const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, sh.orgId));
      const { sendEmail } = await import("@/server/email/service");
      const { shipmentDetailVars } = await import("@/server/email/shipment-details");
      await sendEmail({ event: "weight_discrepancy", to, toKind: "client", orgId: sh.orgId, shipmentId: sh.id, dedupeKey: `weight_discrepancy:${id}`,
        vars: { ...(await shipmentDetailVars(sh.id)), customer_name: org?.name ?? "", order_id: o?.orderNumber ?? "", awb_number: sh.awb ?? "", courier_name: sh.carrierName, booked_weight: kgs(sh.chargeableWeightGrams), courier_weight: kgs(grams),
          charge_details: [receiverLine, walletLine].filter(Boolean).join("\n\n"), dispute_by: due, tracking_link: `${APP_URL()}/portal/tools/weight-discrepancy/?id=${id}` } });
    }
  } catch (e) { console.error("[weight email]", (e as Error).message); }
  await audit({ actorUserId: a.actorUserId ?? undefined, actorKind: a.actorUserId ? "staff" : "system", orgId: sh.orgId, action: "weight_dispute.raised", targetType: "weight_dispute", targetId: id, details: { shipmentId: sh.id, source: a.source, bookedGrams: sh.chargeableWeightGrams, carrierGrams: grams, walletChargePaise: r.walletCharge, receiverExtraPaise: r.receiverExtra, autoCharged: autoCharge, courierExtraPaise: a.courierExtraPaise ?? null } });
  return { status: "created", disputeId: id, chargePaise: r.walletCharge, receiverExtraPaise: r.receiverExtra, calc: r.calc };
}

/** Undisputed discrepancies past their deadline: debit the wallet (once — ledger key wd-charge:<id>). */
export async function chargeDueDisputes(now = new Date(), limit = 100) {
  const db = await getDb();
  const due = await db.select({ id: schema.weightDisputes.id, chargePaise: schema.weightDisputes.chargePaise }).from(schema.weightDisputes)
    .where(and(eq(schema.weightDisputes.status, "open"), lte(schema.weightDisputes.deadlineAt, now))).limit(limit);
  const { resolveWeightDispute } = await import("@/server/admin/disputes");
  await refundFodCharges(limit);
  let charged = 0;
  for (const d of due) {
    // FoD rows (nothing to charge) are simply closed: the courier weight stands, the receiver pays at delivery.
    try { if ((await resolveWeightDispute(d.id, "charge", null)).ok && d.chargePaise > 0) charged++; }
    catch (e) { console.error("[weight]", d.id, (e as Error).message); }
  }
  return { charged };
}

/**
 * Safety net for the few hours (2026-12-01) when FoD discrepancies were debited from the client's wallet: FoD is never
 * a wallet charge (the receiver pays at delivery), so any such debit is refunded automatically, with a credit note and
 * a portal alert, and the discrepancy goes back to "receiver pays". Runs with the scheduled weight job.
 */
export async function refundFodCharges(limit = 100) {
  const db = await getDb();
  const rows = await db.select().from(schema.weightDisputes)
    .where(and(sql`${schema.weightDisputes.calc}->>'fodWalletCharged' = 'true'`, sql`${schema.weightDisputes.chargedAt} is not null`)).limit(limit);
  const { withLedger } = await import("@/server/ledger/db-store");
  const { credit } = await import("@/server/ledger/wallet");
  const { issueAutoNote } = await import("@/server/billing");
  let refunded = 0;
  for (const d of rows) {
    try {
      const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, d.orgId));
      const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, d.shipmentId));
      if (!w || !sh) continue;
      const amount = d.chargePaise;
      if (amount > 0 && d.status !== "waived") {
        await withLedger((st) => credit(st, { walletId: w.id, amount, kind: "weight_reversal", idempotencyKey: `wd-fod-refund:${d.id}`, refType: "weight_dispute", refId: d.id, memo: `Weight discrepancy refunded — AWB ${sh.awb ?? sh.lrNumber ?? ""} is FoD: the receiver pays the freight at delivery`.slice(0, 250) }));
        await issueAutoNote({ orgId: d.orgId, kind: "credit_note", totalPaise: amount, reason: "FoD weight discrepancy — charge reversed (receiver pays at delivery)", refType: "dispute", refId: d.id });
        await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: d.orgId, kind: "wallet", href: `/portal/tools/weight-discrepancy/?id=${d.id}`,
          title: `${formatINR(amount)} refunded to your wallet: AWB ${sh.awb ?? sh.lrNumber ?? ""} is FoD — the receiver pays the updated freight at delivery.`.slice(0, 200) });
      }
      // back to the FoD outcome: receiver pays the courier's higher freight, nothing on the wallet
      const c = (d.calc ?? {}) as Record<string, unknown> & { receiverBeforePaise?: number; receiverAfterPaise?: number };
      const fodCalc = { ...c, fodWalletCharged: false, fodRefunded: true, walletChargePaise: 0 };
      if (c.receiverAfterPaise != null && sh.receiverFreightPaise === c.receiverBeforePaise) await db.update(schema.shipments).set({ receiverFreightPaise: c.receiverAfterPaise }).where(eq(schema.shipments.id, sh.id));
      const status = d.status === "disputed" || d.status === "waived" ? d.status : d.deadlineAt > new Date() ? "open" : "accepted";
      await db.update(schema.weightDisputes).set({ chargePaise: 0, chargedAt: null, status, resolution: status === "accepted" ? "FoD — the receiver pays the updated freight at delivery. No wallet charge." : null, calc: fodCalc }).where(eq(schema.weightDisputes.id, d.id));
      refunded++;
    } catch (e) { console.error("[weight fod refund]", d.id, (e as Error).message); }
  }
  return refunded;
}

// ---------- courier report import (CSV) ----------

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const AWB_H = [/^(awb|waybill|lr|lrn|lr ?n(o|um|umber)?|awb ?n(o|um|umber)?|docket( n(o|um|umber))?|tracking( id| n(o|umber))?|wbn)$/];
const WT_H = [/charged( weight| wt)?/, /chargeable( weight| wt)/, /billed( weight| wt)/, /revised( weight| wt)/, /courier( weight| wt)/, /applied weight/, /^weight\b/];
const EXTRA_H = [/(extra|excess|additional|difference|discrepancy|differential)( freight)?( charge| amount| amt)?/];

function findCol(header: string[], pats: RegExp[], skip: number[] = []) {
  for (const p of pats) {
    const i = header.findIndex((h, j) => !skip.includes(j) && p.test(h));
    if (i >= 0) return i;
  }
  return -1;
}

export interface ImportRow {
  line: number; ref: string; status: "ok" | "not_found" | "no_extra" | "exists" | "no_quote" | "invalid";
  message?: string; shipmentId?: string; orgName?: string; awb?: string | null; carrierName?: string;
  bookedGrams?: number; carrierGrams?: number; courierExtraPaise?: number | null; chargePaise?: number; receiverExtraPaise?: number; note?: string;
}

/** Parse a courier weight report: AWB/LR, charged weight (kg, or grams when the header says g / gm / grams), optional extra amount (₹, pre-tax). */
type ReportRow = {
  line: number; ref: string; grams: number | null; extraPaise: number | null; note?: string;
  /** Aggregator export (old and new charge columns): GST basis of the amounts is worked out per shipment. */
  oldChargePaise?: number; newChargePaise?: number;
  /** When the courier raised it (its own dispute window runs from here). */
  raisedAt?: Date;
  /** Courier already settled it (e.g. dispute accepted): not raised again. */
  skip?: string;
};
const inr = (v: string) => Math.round(Number(v.replace(/,/g, "")) * 100);

/**
 * Courier weight-discrepancy e-mails (one or several pasted together), e.g. Delhivery B2B:
 * "LR 323198958 ... initial charged weight of 30 kg ... the charged weight of this LR is 41 kg ... increased from INR 739.19
 * to INR 885.74 ... Pre-tax Freight Charges 750.63". Extra (pre-tax) = new pre-tax − old total ÷ 1.18; without the pre-tax
 * line, (new − old) ÷ 1.18. Amounts in these mails include GST at 18%.
 */
export function parseCourierMails(text: string): ReportRow[] {
  const t = text.replace(/\u00a0/g, " ");
  const starts = [...t.matchAll(/\bLR\s*(?:no\.?|number)?\s*[:#]?\s*(\d{6,})/gi)];
  const rows: ReportRow[] = [];
  let prev = "";
  starts.forEach((m, i) => {
    if (m[1] === prev) return;
    prev = m[1];
    const next = starts.slice(i + 1).find((x) => x[1] !== m[1]);
    const seg = t.slice(m.index, next?.index ?? t.length);
    const fin = seg.match(/charged weight of this LR is\s*([\d.]+)\s*kg/i) ?? seg.match(/(?:revised|final|new|actual) charged weight[^\d]{0,40}([\d.]+)\s*kg/i);
    if (!fin) return;
    const init = seg.match(/initial charged weight of\s*([\d.]+)\s*kg/i);
    const amt = seg.match(/increased from\s*(?:INR|Rs\.?|₹)\s*([\d,]+(?:\.\d+)?)\s*to\s*(?:INR|Rs\.?|₹)\s*([\d,]+(?:\.\d+)?)/i);
    const pre = seg.match(/Pre-?\s?tax Freight Charges?\s*(?:₹|Rs\.?|INR)?\s*([\d,]+(?:\.\d+)?)/i);
    let extra: number | null = null;
    if (amt) {
      const oldPre = Math.round((inr(amt[1]) * 100) / 118);
      extra = pre ? inr(pre[1]) - oldPre : Math.round(((inr(amt[2]) - inr(amt[1])) * 100) / 118);
      if (!(extra > 0)) extra = null;
    }
    rows.push({ line: rows.length + 1, ref: m[1], grams: Math.round(Number(fin[1]) * 1000), extraPaise: extra,
      note: `Courier re-weigh: ${init ? `${init[1]} kg → ` : ""}${fin[1]} kg` }); // no courier amounts: the client must not see our cost
  });
  return rows;
}

export function parseWeightReport(text: string): { rows: ReportRow[]; error?: string } {
  if (/charged weight of this LR|initial charged weight/i.test(text)) {
    const rows = parseCourierMails(text);
    return rows.length ? { rows } : { rows: [], error: "Could not read the LR and charged weight from this e-mail text" };
  }
  const all = parseCsv(text);
  if (all.length < 2) return { rows: [], error: "The file has no data rows" };
  const header = all[0].map(norm);
  const ai = findCol(header, AWB_H);
  const wi = findCol(header, WT_H, [ai]);
  const xi = findCol(header, EXTRA_H, [ai, wi]);
  // Aggregator export (e.g. "entered_weight_charges" and "courier_weight_charges"): extra = new − old charge.
  const oi = header.findIndex((h) => /^(entered|applied|old|initial|booked)( weight)? (charges?|freight|amount)$/.test(h));
  const ni = header.findIndex((h) => /^(courier|charged|new|revised|final)( weight)? (charges?|freight|amount)$/.test(h));
  const di = header.findIndex((h) => /^(updated|discrepancy|raised) date$/.test(h));
  const si = header.findIndex((h) => /^(dispute )?status$/.test(h) && /dispute/.test(h));
  if (ai < 0 || wi < 0) return { rows: [], error: "Need an AWB / LR column and a charged-weight column (e.g. \"AWB\", \"Charged Weight (kg)\")" };
  const grams = /\b(g|gm|gms|gram|grams)\b/.test(header[wi]) && !/\bkg\b/.test(header[wi]);
  const num = (v: string | undefined) => { const n = Number(String(v ?? "").replace(/[₹,\s]|rs\.?|kgs?|gms?/gi, "")); return Number.isFinite(n) ? n : NaN; };
  const rows = all.slice(1, MAX_IMPORT_ROWS + 1).map((r, i) => {
    const w = num(r[wi]), x = xi >= 0 ? num(r[xi]) : NaN;
    const row: ReportRow = { line: i + 2, ref: String(r[ai] ?? "").trim(), grams: w > 0 ? Math.round(grams ? w : w * 1000) : null, extraPaise: x > 0 ? Math.round(x * 100) : null };
    if (oi >= 0 && ni >= 0 && xi < 0) {
      const o = num(r[oi]), n = num(r[ni]);
      if (o > 0 && n > o) {
        row.oldChargePaise = Math.round(o * 100); row.newChargePaise = Math.round(n * 100); row.extraPaise = row.newChargePaise - row.oldChargePaise;
        row.note = `Courier re-weigh: ${w} kg`;
      }
    }
    if (di >= 0) { const d = new Date(`${r[di]} 12:00 GMT+0530`); if (!Number.isNaN(d.getTime())) row.raisedAt = d; }
    if (si >= 0 && /accept|revers|refund|closed|resolved/i.test(r[si] ?? "")) row.skip = `Courier status: ${r[si]}`;
    return row;
  });
  return { rows };
}

/**
 * Extra amount before GST. Aggregator exports do not say whether their charges include GST, so it is read from the
 * shipment: the old charge is compared with the pre-tax cost we booked (≈ cost → pre-tax; ≈ cost × 1.18 → incl. GST).
 */
export function preTaxExtra(r: { extraPaise: number | null; oldChargePaise?: number }, s: { costPaise: number; carrierChargePaise: number | null }): number | null {
  if (r.extraPaise == null || r.oldChargePaise == null) return r.extraPaise;
  const base = s.carrierChargePaise ?? s.costPaise;
  const inclusive = base > 0 && Math.abs(r.oldChargePaise - base * 1.18) < Math.abs(r.oldChargePaise - base);
  return inclusive ? Math.round((r.extraPaise * 100) / 118) : r.extraPaise;
}

/** Courier (aggregator) dispute window: 8 days from when it raised the discrepancy. */
export const COURIER_WINDOW_DAYS = 8;
/**
 * The client must answer before the courier's own window closes, so we can still dispute it there: courier deadline
 * minus 2 days, at least 2 days from now (if the courier window is already shut) and never more than 7 days.
 */
export function clientDeadline(raisedAt: Date | undefined, now = new Date()): Date | undefined {
  if (!raisedAt) return undefined;
  const t = raisedAt.getTime() + (COURIER_WINDOW_DAYS - 2) * 86400_000;
  return new Date(Math.min(now.getTime() + DISPUTE_WINDOW_DAYS * 86400_000, Math.max(now.getTime() + 2 * 86400_000, t)));
}

/** Preview (commit = false) or apply (commit = true) a courier weight report. Preview writes nothing. */
export async function importWeightReport(text: string, opts: { commit: boolean; actorUserId: string | null }): Promise<{ rows: ImportRow[]; error?: string; created: number; totalChargePaise: number }> {
  const parsed = parseWeightReport(text);
  if (parsed.error) return { rows: [], error: parsed.error, created: 0, totalChargePaise: 0 };
  const db = await getDb();
  const refs = [...new Set(parsed.rows.map((r) => r.ref).filter(Boolean))];
  const ships = refs.length ? await db.select({ s: schema.shipments, org: schema.orgs.businessName }).from(schema.shipments).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
    .where(or(inArray(schema.shipments.awb, refs), inArray(schema.shipments.lrNumber, refs))) : [];
  const byRef = new Map<string, (typeof ships)[number]>();
  for (const x of ships) { if (x.s.awb) byRef.set(x.s.awb, x); if (x.s.lrNumber) byRef.set(x.s.lrNumber, x); }
  const out: ImportRow[] = [];
  const seen = new Set<string>();
  let created = 0, total = 0;
  for (const r of parsed.rows) {
    const base: ImportRow = { line: r.line, ref: r.ref, status: "invalid" };
    if (!r.ref || !r.grams) { out.push({ ...base, message: !r.ref ? "No AWB / LR" : "No charged weight" }); continue; }
    if (r.skip) { out.push({ ...base, status: "no_extra", message: r.skip }); continue; }
    const m = byRef.get(r.ref);
    if (!m) { out.push({ ...base, status: "not_found", message: "No Vishwaship shipment with this AWB / LR" }); continue; }
    const info = { note: r.note, shipmentId: m.s.id, orgName: m.org, awb: m.s.awb, carrierName: m.s.carrierName, bookedGrams: m.s.chargeableWeightGrams, carrierGrams: r.grams, courierExtraPaise: r.extraPaise };
    if (seen.has(m.s.id)) { out.push({ ...base, ...info, status: "exists", message: "Listed twice in this file" }); continue; }
    seen.add(m.s.id);
    const extra = preTaxExtra(r, m.s);
    info.courierExtraPaise = extra;
    const deadlineAt = clientDeadline(r.raisedAt);
    if (opts.commit) {
      const res = await raiseWeightDiscrepancy({ shipmentId: m.s.id, carrierGrams: r.grams, courierExtraPaise: extra, source: "csv", actorUserId: opts.actorUserId, ...(deadlineAt ? { deadlineAt } : {}), ...(r.note ? { evidence: [{ kind: "courier", label: r.note }] } : {}) });
      if (res.status === "created") { created++; total += res.chargePaise; out.push({ ...base, ...info, status: "ok", chargePaise: res.chargePaise, receiverExtraPaise: res.receiverExtraPaise || undefined }); }
      else out.push({ ...base, ...info, status: res.status, message: res.message });
    } else {
      const res = await evaluate(m.s, r.grams, extra);
      if (res.status === "ok") { total += res.walletCharge; out.push({ ...base, ...info, status: "ok", chargePaise: res.walletCharge, receiverExtraPaise: res.receiverExtra || undefined }); }
      else out.push({ ...base, ...info, status: res.status, message: res.message });
    }
  }
  if (opts.commit) await audit({ actorUserId: opts.actorUserId, actorKind: opts.actorUserId ? "staff" : "system", action: "weight_dispute.import", targetType: "weight_dispute", targetId: "import", details: { rows: parsed.rows.length, created, totalChargePaise: total } });
  return { rows: out, created, totalChargePaise: total };
}
