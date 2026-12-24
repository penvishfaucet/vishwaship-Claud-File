import "server-only";
import { and, desc, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { credit, debit } from "@/server/ledger/wallet";
import { staffAlert } from "@/server/payments/recharge";
import type { PricedQuote } from "@/server/pricing/engine";
import { isReturnEvent } from "@/lib/courier-events";
import { newId } from "@/server/util/ids";
import { courierGaveBack, raiseWeightDiscrepancy } from "@/server/weight/service";
import type { CourierLine } from "./auto";

/**
 * Any OTHER charge a courier partner takes for one of our shipments (owner 2026-12-23: "whatever charge comes on us,
 * add the margin and take it from the client's wallet"). Freight, COD fee, weight and RTO have their own places; this is
 * everything else: address change, platform fee, RTO-risk fee, a charge the partner starts tomorrow …
 *
 *   charge = the courier's real amount + the margin of that order + GST, once per courier line.
 * Waits for a person (state "held" + bell) instead of being debited: far above the shipment's own cost, a weight charge
 * without a weight discrepancy, an RTO charge on a parcel not marked as returned, or FoD (the receiver pays).
 * A courier credit never moves the wallet by itself: a bell asks staff to press "Give back".
 */
export type ExtraKind = "other" | "weight" | "rto" | "credit";
export type ExtraLine = CourierLine & { shipmentId: string; kind: ExtraKind };
const GST_BPS = 1800;
const withGst = (pre: number) => pre + Math.round((pre * GST_BPS) / 10_000);
const inr = (p: number) => `₹${(p / 100).toFixed(2)}`;
/** Above max(1.5 × the forward courier cost, ₹50) pre-GST a person looks first. */
const tooHigh = (pre: number, costPaise: number) => pre > Math.max(Math.round(costPaise * 1.5), 5_000);

/** A Velocity event that is not freight, COD, a return or a cancel. */
export function velocityExtraKind(event: string, debitLine: boolean): ExtraKind | null {
  const e = event.toLowerCase();
  if (/^shipment_(debit|credit)$/.test(e) || /cod/.test(e) || isReturnEvent(e)) return null;
  if (!debitLine) return "credit";
  return /weight|discrepan/.test(e) ? "weight" : "other";
}

/** Shipmozo passbook wordings that are already handled elsewhere. */
const SMZ_KNOWN = /order\s+shipping\s+amount|weight\s+shipping\s+amount|order\s+cancel|\bcod\b|recharge|secure|insurance/i;
/** Lines of the Shipmozo passbook nobody else handles, per AWB (amounts include GST). */
export function shipmozoExtraLines(rows: Array<Record<string, unknown>>): Array<CourierLine & { awb: string; kind: ExtraKind }> {
  const out: Array<CourierLine & { awb: string; kind: ExtraKind }> = [];
  for (const r of rows) {
    const text = String(r.narration ?? r.description ?? "").trim();
    const awb = String(r.awb_number ?? "").trim().toUpperCase(), type = String(r.type ?? "").toUpperCase();
    const amt = Math.round(Number(String(r.amount ?? "").replace(/[₹,\s+-]/g, "")) * 100);
    if (!text || !awb || r.id == null || !(amt > 0) || SMZ_KNOWN.test(text) || (type !== "DEBIT" && type !== "CREDIT")) continue;
    const isRto = /\brto\b/i.test(text);
    if (isRto && type === "CREDIT") continue; // a returned RTO charge: rto/auto.ts
    const pre = Math.round((amt * 10_000) / (10_000 + GST_BPS)), at = new Date(`${String(r.created_at ?? "").replace(",", "")} GMT+0530`);
    out.push({ awb, id: `smz:${r.id}`, at: (Number.isNaN(at.getTime()) ? new Date() : at).toISOString(), prePaise: pre, gstPaise: amt - pre, text, kind: isRto ? "rto" : type === "CREDIT" ? "credit" : /weight/i.test(text) ? "weight" : "other" });
  }
  return out;
}

const isWeightCredit = (l: { kind: ExtraKind; text: string }) => l.kind === "credit" && /weight|discrepan/i.test(l.text);

/**
 * Shipmozo's passbook on a parcel: first "Order Shipping amount Deducted", later "… Weight shipping amount Deducted" and what
 * it gives back. Per AWB with a returned weight / shipping amount after a weight charge: what Shipmozo still keeps above the
 * first shipping amount (pre-GST). Only when the first debit is in the rows too, and never on a cancelled parcel.
 */
export function shipmozoWeightKept(rows: Array<Record<string, unknown>>): Map<string, number> {
  const by = new Map<string, Array<{ id: number; weight: boolean; amt: number }>>(), cancelled = new Set<string>(), out = new Map<string, number>();
  for (const r of rows) {
    const text = String(r.narration ?? r.description ?? ""), awb = String(r.awb_number ?? "").trim().toUpperCase(), type = String(r.type ?? "").toUpperCase();
    if (!awb) continue;
    if (/cancel/i.test(text)) { cancelled.add(awb); continue; }
    const amt = Math.round(Number(String(r.amount ?? "").replace(/[₹,\s+-]/g, "")) * 100), id = Number(r.id);
    const weight = /weight/i.test(text);
    if ((!weight && !/order\s+shipping\s+amount/i.test(text)) || !(amt > 0) || !Number.isFinite(id) || (type !== "DEBIT" && type !== "CREDIT")) continue;
    by.set(awb, [...(by.get(awb) ?? []), { id, weight, amt: type === "DEBIT" ? amt : -amt }]);
  }
  for (const [awb, l] of by) {
    if (cancelled.has(awb)) continue;
    l.sort((a, b) => a.id - b.id);
    const first = l[0], at = l.findIndex((x) => x.weight && x.amt > 0);
    if (first.weight || first.amt < 0 || at < 0 || !l.slice(at + 1).some((x) => x.amt < 0)) continue;
    const net = l.reduce((t, x) => t + x.amt, 0);
    // less than the first amount is no weight refund but something else: a person's matter
    if (net >= first.amt - 100) out.set(awb, Math.max(0, Math.round(((net - first.amt) * 10_000) / (10_000 + GST_BPS))));
  }
  return out;
}

/** What the customer pays (incl. GST) for a courier charge of `pre`. */
export const extraPrice = (pre: number, markupBps: number) => withGst(Math.round((pre * (10_000 + Math.max(0, markupBps))) / 10_000));

/**
 * A weight charge the partner already took (Velocity) becomes a weight discrepancy with the real amount, so the customer
 * is debited at once and can dispute it like any other (the same on every partner). Without a higher courier weight it stays
 * a line that waits for a person. Velocity lists all lines of a parcel every time, so what it gave back is taken off; when
 * nothing is left, the customer is refunded.
 */
async function raiseWeightLines(lines: ExtraLine[]) {
  const db = await getDb(), sum = new Map<string, number>();
  const back = new Set<string>();
  for (const l of lines) {
    if (l.kind === "weight") sum.set(l.shipmentId, (sum.get(l.shipmentId) ?? 0) + l.prePaise);
    else if (isWeightCredit(l)) { sum.set(l.shipmentId, (sum.get(l.shipmentId) ?? 0) - l.prePaise); back.add(l.shipmentId); }
  }
  for (const [shipmentId, pre] of sum) {
    try {
      if (back.has(shipmentId) && (await courierGaveBack(shipmentId, pre, "courier_charges")) !== "none") continue;
      if (!(pre > 0)) continue;
      const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, shipmentId));
      const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, shipmentId)).limit(1);
      if (!s || (d && (d.status === "waived" || (d.courierExtraPaise ?? 0) >= pre - 100))) continue;
      let grams = s.carrierWeightGrams ?? 0;
      if (s.provider === "velocity" && s.awb) {
        const [a] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, s.providerAccountId));
        const { velocityAppliedGrams } = await import("@/server/providers/velocity");
        const { providerContext } = await import("@/server/providers/registry");
        grams = Math.max(grams, (a && (await velocityAppliedGrams(await providerContext(a), s.awb))) || 0);
      }
      if (!(grams > s.chargeableWeightGrams)) continue;
      await raiseWeightDiscrepancy({ shipmentId, carrierGrams: grams, courierExtraPaise: pre, source: "api" });
    } catch (e) { console.error("[weight line]", shipmentId, (e as Error).message); }
  }
}

/** Save new lines (each once) and debit what may be debited. */
export async function applyExtraLines(lines: ExtraLine[]): Promise<{ debited: number; debitedPaise: number; held: number }> {
  const db = await getDb(), X = schema.courierExtraCharges;
  const res = { debited: 0, debitedPaise: 0, held: 0 };
  await raiseWeightLines(lines);
  const known = lines.length ? new Set((await db.select({ id: X.lineId }).from(X).where(inArray(X.lineId, lines.map((l) => l.id)))).map((x) => x.id)) : new Set<string>();
  for (const l of lines) {
    if (known.has(l.id)) continue; known.add(l.id);
    const [row] = await db.select({ s: schema.shipments, q: schema.quotes }).from(schema.shipments).leftJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId)).where(eq(schema.shipments.id, l.shipmentId));
    if (!row) continue;
    const { s, q } = row;
    if (l.kind === "rto" && s.status.startsWith("rto")) continue; // charged by rto/auto.ts
    if ((l.kind === "weight" || isWeightCredit(l)) && (await hasDispute(s.id))) continue; // charged and refunded as a weight discrepancy
    const why = l.kind === "credit" ? `The courier gave back ${inr(l.prePaise + l.gstPaise)}: check whether the customer gets it back`
      : l.kind === "rto" ? "RTO charge, but the parcel is not marked as returned: ask the courier"
      : l.kind === "weight" ? "Weight charge, but the courier has not reported a new weight"
      : s.freightPayer === "receiver" ? "FoD order: the receiver pays the courier"
      : tooHigh(l.prePaise, s.costPaise) ? `Much more than the shipment's own cost (${inr(withGst(s.costPaise))})` : null;
    const charge = l.kind === "credit" || l.kind === "rto" ? 0 : extraPrice(l.prePaise, (q?.priced as PricedQuote | undefined)?.markup?.bps ?? 0);
    const id = newId("xc");
    const made = await db.insert(X).values({ id, orgId: s.orgId, shipmentId: s.id, lineId: l.id, kind: l.kind, label: l.text.slice(0, 200), courierAt: new Date(l.at), courierPrePaise: l.prePaise, courierGstPaise: l.gstPaise,
      chargePaise: charge, state: why ? "held" : "pending", holdReason: why }).onConflictDoNothing().returning({ id: X.id });
    if (made.length && why) await staffAlert("courier_extra_charge", `${s.awb}: courier ${l.kind === "credit" ? "credit" : "charge"} "${l.text}" ${inr(l.prePaise + l.gstPaise)} needs your check`, "/admin/rto-charges/other/");
  }
  // held lines that found their own place meanwhile
  for (const h of await db.select({ x: X, st: schema.shipments.status }).from(X).innerJoin(schema.shipments, eq(schema.shipments.id, X.shipmentId)).where(and(eq(X.state, "held"), inArray(X.kind, ["rto", "weight"]))))
    if (h.x.kind === "rto" ? h.st.startsWith("rto") : await hasDispute(h.x.shipmentId))
      await db.update(X).set({ state: "dismissed", holdReason: h.x.kind === "rto" ? "Charged as RTO" : "Charged as a weight discrepancy", updatedAt: new Date() }).where(and(eq(X.id, h.x.id), eq(X.state, "held")));
  // new ones, and any left from a run that stopped half way
  for (const p of await db.select({ id: X.id }).from(X).where(eq(X.state, "pending"))) { const c = await take(p.id, null); if (c) { res.debited++; res.debitedPaise += c; } }
  res.held = (await db.select({ id: X.id }).from(X).where(eq(X.state, "held"))).length;
  return res;
}

async function hasDispute(shipmentId: string) {
  const db = await getDb();
  return (await db.select({ id: schema.weightDisputes.id }).from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, shipmentId)).limit(1)).length > 0;
}

/** Debit one line; the ledger key makes a second press harmless. */
async function take(id: string, staffId: string | null): Promise<number> {
  const db = await getDb(), X = schema.courierExtraCharges;
  const [r] = await db.select({ x: X, awb: schema.shipments.awb, orderId: schema.orders.id, order: schema.orders.orderNumber }).from(X).innerJoin(schema.shipments, eq(schema.shipments.id, X.shipmentId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(X.id, id));
  if (!r || !["pending", "held"].includes(r.x.state) || r.x.chargePaise <= 0) return 0;
  const [w] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, r.x.orgId));
  if (!w) throw new Error("The customer has no wallet");
  await withLedger((st) => debit(st, { walletId: w.id, amount: r.x.chargePaise, kind: "courier_charge", idempotencyKey: `xc:${id}`, refType: "shipment", refId: r.x.shipmentId, memo: `Additional courier charge AWB ${r.awb ?? ""}`.trim(), allowNegative: true }));
  const upd = await db.update(X).set({ state: "charged", chargedAt: new Date(), holdReason: null, updatedAt: new Date() }).where(and(eq(X.id, id), inArray(X.state, ["pending", "held"]))).returning({ id: X.id });
  if (!upd.length) return 0;
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.x.orgId, kind: "wallet", href: `/portal/orders/${r.orderId}/`, title: `${r.order}: additional courier charge ${inr(r.x.chargePaise)} deducted from your wallet (AWB ${r.awb ?? "—"})` }).catch(() => null);
  await audit({ actorUserId: staffId ?? undefined, actorKind: staffId ? "staff" : "system", orgId: r.x.orgId, action: "courier_extra.charge", targetType: "shipment", targetId: r.x.shipmentId, details: { line: r.x.lineId, label: r.x.label, courierPaise: r.x.courierPrePaise + r.x.courierGstPaise, chargePaise: r.x.chargePaise } });
  return r.x.chargePaise;
}

/** Staff: debit a held line, close it without a charge, or give a debited one back. */
export async function decideExtra(id: string, op: "charge" | "dismiss" | "refund", staffId: string): Promise<{ ok: boolean; message: string }> {
  const db = await getDb(), X = schema.courierExtraCharges;
  const [x] = await db.select().from(X).where(eq(X.id, id));
  if (!x) return { ok: false, message: "Charge not found" };
  if (op === "charge") {
    if (x.state !== "held" || x.chargePaise <= 0) return { ok: false, message: "This line cannot be charged" };
    const c = await take(id, staffId);
    return { ok: c > 0, message: c > 0 ? `${inr(c)} debited` : "Nothing was debited" };
  }
  if (op === "dismiss") {
    const u = await db.update(X).set({ state: "dismissed", updatedAt: new Date() }).where(and(eq(X.id, id), eq(X.state, "held"))).returning({ id: X.id });
    if (u.length) await audit({ actorUserId: staffId, actorKind: "staff", orgId: x.orgId, action: "courier_extra.dismiss", targetType: "shipment", targetId: x.shipmentId, details: { line: x.lineId } });
    return { ok: u.length > 0, message: u.length ? "Closed, nothing charged" : "This line is not waiting" };
  }
  if (x.state !== "charged") return { ok: false, message: "This line was not charged" };
  const [w] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, x.orgId));
  await withLedger((st) => credit(st, { walletId: w.id, amount: x.chargePaise, kind: "courier_charge_refund", idempotencyKey: `xc-back:${id}`, refType: "shipment", refId: x.shipmentId, memo: "Additional courier charge returned" }));
  await db.update(X).set({ state: "refunded", updatedAt: new Date() }).where(eq(X.id, id));
  // already on a GST invoice: a credit note takes it off again
  const { invoicedKeys } = await import("@/server/gst/invoicing");
  if ((await invoicedKeys(x.orgId)).keys.has(`extra:${id}`)) await (await import("@/server/billing")).issueAutoNote({ orgId: x.orgId, kind: "credit_note", totalPaise: x.chargePaise, reason: "Additional courier charge returned", refType: "courier_extra", refId: id, actor: staffId });
  await audit({ actorUserId: staffId, actorKind: "staff", orgId: x.orgId, action: "courier_extra.refund", targetType: "shipment", targetId: x.shipmentId, details: { line: x.lineId, amountPaise: x.chargePaise } });
  return { ok: true, message: `${inr(x.chargePaise)} returned to the customer` };
}

/** Velocity's other fees on the shipments of the last 30 days, at most 300 AWBs (3 calls) a round, in turn. */
export async function readVelocityExtras(round: number): Promise<ExtraLine[]> {
  const db = await getDb(), S = schema.shipments;
  const all = (await db.select({ id: S.id, awb: S.awb, acct: S.providerAccountId }).from(S).where(and(eq(S.provider, "velocity"), eq(S.bookingStatus, "confirmed"), notInArray(S.status, ["cancelled"]), sql`${S.awb} is not null`, gte(S.createdAt, new Date(Date.now() - 30 * 86400_000)))).orderBy(desc(S.createdAt)));
  const parts = Math.max(1, Math.ceil(all.length / 300)), p = (round % parts) * 300, mine = all.slice(p, p + 300);
  if (!mine.length) return [];
  const { velocityShippingCharges } = await import("@/server/providers/velocity");
  const { providerContext } = await import("@/server/providers/registry");
  const out: ExtraLine[] = [];
  for (const a of await db.select().from(schema.providerAccounts).where(inArray(schema.providerAccounts.id, [...new Set(mine.map((s) => s.acct))]))) {
    const r = await velocityShippingCharges(await providerContext(a), mine.filter((s) => s.acct === a.id).map((s) => s.awb!));
    if (!r.ok) throw new Error(r.error.message);
    for (const c of r.value) {
      const s = mine.find((x) => x.awb!.toUpperCase() === c.awb.toUpperCase());
      if (!s || c.error) continue;
      const n: Record<string, number> = {};
      for (const l of c.extra) {
        const kind = velocityExtraKind(l.event, l.prePaise > 0);
        if (!kind) continue;
        const i = (n[l.event] = (n[l.event] ?? -1) + 1), pre = Math.abs(l.prePaise);
        out.push({ shipmentId: s.id, kind, id: `vel:${s.awb}:${l.event}:${i}`, at: l.at ?? new Date().toISOString(), prePaise: pre, gstPaise: withGst(pre) - pre, text: l.event.replace(/_/g, " ") });
      }
    }
  }
  return out;
}

/** Shipmozo lines → our shipments. */
export async function matchShipmozoExtras(rows: Array<Record<string, unknown>>, account = "shipmozo"): Promise<ExtraLine[]> {
  const lines = shipmozoExtraLines(rows);
  if (!lines.length) return [];
  const db = await getDb(), S = schema.shipments;
  const ships = await db.select({ id: S.id, awb: S.awb }).from(S).where(and(eq(S.provider, account), eq(S.bookingStatus, "confirmed"), inArray(sql`upper(${S.awb})`, [...new Set(lines.map((l) => l.awb))])));
  return lines.flatMap((l) => { const s = ships.find((x) => x.awb!.toUpperCase() === l.awb); return s ? [{ ...l, shipmentId: s.id }] : []; });
}

/** Admin list, newest first. */
export async function extraLedger() {
  const db = await getDb(), X = schema.courierExtraCharges;
  return db.select({ x: X, awb: schema.shipments.awb, courier: schema.shipments.carrierName, order: schema.orders.orderNumber, customer: schema.orgs.businessName }).from(X)
    .innerJoin(schema.shipments, eq(schema.shipments.id, X.shipmentId)).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, X.orgId)).orderBy(desc(X.createdAt)).limit(500);
}
