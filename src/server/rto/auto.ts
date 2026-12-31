import { SHIPMOZO_ADAPTERS, SHIPMOZO_NAME } from "@/lib/shipmozo-accounts";
import "server-only";
import { and, eq, gte, inArray, like, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { staffAlert } from "@/server/payments/recharge";
import type { PricedQuote } from "@/server/pricing/engine";
import { newId } from "@/server/util/ids";
import { confirmRtoCharge, sweepRtoCharges } from "./charges";
import { applyExtraLines, matchShipmozoExtras, readVelocityExtras, shipmozoWeightKept, type ExtraLine } from "./extra";
import { courierGaveBack } from "@/server/weight/service";

/**
 * RTO charges, fully automatic (owner 2026-12-22, AWB 376210599451: Velocity took ₹34.22 for the return, the customer
 * paid nothing and the order still showed a profit).
 *
 *   1. Read what the courier partner REALLY took for each return, line by line:
 *        Velocity  — its shipping-charges API, events named "…rto…" (every 30 minutes)
 *        Shipmozo  — the panel passbook, "Order RTO amount Deducted" / "Order Rto Amount Refund" (every 3 hours)
 *        others    — RTO lines of an uploaded passbook or an imported courier bill
 *      Lines are merged by their id, so a line is never counted twice and a short / failed read never removes one.
 *   2. Charge the customer: the RTO price shown at booking (the estimate), or the courier's real cost + this order's
 *      margin when that is higher, so a return never makes a loss. A Flat plan with its own RTO price: exactly that
 *      price. RTO included in the plan: nothing is charged, the cost is only recorded.
 *   3. The courier gives the money back → the customer gets it back too.
 * No courier line = no charge. A charge staff set by hand is never changed. A courier charge far above the forward cost
 * is not passed on by itself: it waits for a person (hold_reason + bell).
 */
export type CourierLine = { id: string; at: string; prePaise: number; gstPaise: number; text: string };
const GST_BPS = 1800;
const DAYS = 60;
/** A return costing more than this × the forward courier cost is checked by a person first. */
const HOLD_FACTOR = 1.5;
const withGst = (pre: number) => pre + Math.round((pre * GST_BPS) / 10_000);
const preOf = (incl: number) => Math.round((incl * 10_000) / (10_000 + GST_BPS));
const inr = (p: number) => `₹${(p / 100).toFixed(2)}`;

type Rc = typeof schema.rtoCharges.$inferSelect;
type Ship = typeof schema.shipments.$inferSelect;

/** Known lines + the lines read now; same id = same line. */
export function mergeLines(old: CourierLine[], now: CourierLine[]): CourierLine[] {
  const seen = new Set(old.map((l) => l.id));
  const out = [...old];
  for (const l of now) if (!seen.has(l.id)) { seen.add(l.id); out.push(l); }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** What the customer pays (incl. GST) for a return that cost `costPre` (pre-GST, net of refunds). */
export function customerRto(a: { costPre: number; estimatePaise: number; markupBps: number; covered: boolean; fixedPrice: boolean }): number {
  if (a.costPre <= 0) return 0;
  if (a.covered) return withGst(a.costPre); // recorded only: confirmRtoCharge never debits a covered return
  if (a.fixedPrice) return a.estimatePaise;
  return Math.max(a.estimatePaise, withGst(Math.round((a.costPre * (10_000 + a.markupBps)) / 10_000)));
}

/** "22 Dec 2026, 01:53 PM" (India time) → Date. */
export function panelDate(v: unknown): Date | null {
  const d = new Date(`${String(v ?? "").replace(",", "")} GMT+0530`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** RTO lines of the Shipmozo panel passbook (amounts include GST), per AWB. COD reversals are not a return charge. */
export function shipmozoRtoLines(rows: Array<Record<string, unknown>>): Map<string, CourierLine[]> {
  const out = new Map<string, CourierLine[]>();
  for (const r of rows) {
    const text = String(r.narration ?? r.description ?? "");
    if (!/\brto\s+amount\b/i.test(text) || /\bcod\b/i.test(text)) continue;
    const awb = String(r.awb_number ?? "").trim().toUpperCase();
    const amt = Math.round(Number(String(r.amount ?? "").replace(/[₹,\s+-]/g, "")) * 100);
    const type = String(r.type ?? "").toUpperCase();
    if (!awb || r.id == null || !(amt > 0) || (type !== "DEBIT" && type !== "CREDIT")) { console.error("[rto auto] Shipmozo RTO line not understood", r.id, text); continue; }
    const s = type === "DEBIT" ? 1 : -1, pre = preOf(amt);
    out.set(awb, [...(out.get(awb) ?? []), { id: `smz:${r.id}`, at: (panelDate(r.created_at) ?? new Date()).toISOString(), prePaise: s * pre, gstPaise: s * (amt - pre), text }]);
  }
  return out;
}

/** Save the lines on the return and settle the customer. Returns the wallet movement (paise, + = debited). */
export async function applyCourierLines(shipmentId: string, found: CourierLine[]): Promise<{ delta: number; held: boolean }> {
  const db = await getDb();
  const [row] = await db.select({ rc: schema.rtoCharges, s: schema.shipments, q: schema.quotes, o: schema.orders }).from(schema.rtoCharges)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.rtoCharges.shipmentId)).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .leftJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId)).where(eq(schema.rtoCharges.shipmentId, shipmentId));
  if (!row || !row.s.status.startsWith("rto")) return { delta: 0, held: false };
  const { rc, s, q, o } = row;
  const lines = mergeLines((rc.courierLines as CourierLine[]) ?? [], found);
  if (!lines.length) return { delta: 0, held: false };
  const pre = lines.reduce((t, l) => t + l.prePaise, 0), gst = lines.reduce((t, l) => t + l.gstPaise, 0);
  // updated_at is left alone: it dates the customer's charge on the GST invoice
  if (lines.length !== ((rc.courierLines as CourierLine[]) ?? []).length)
    await db.update(schema.rtoCharges).set({ courierLines: lines, courierPrePaise: pre, courierGstPaise: gst, courierAt: new Date(lines[lines.length - 1].at) }).where(eq(schema.rtoCharges.id, rc.id));
  if (rc.source && rc.source !== "integration") return { delta: 0, held: false }; // set by a person / a bill: never overridden

  const priced = q?.priced as PricedQuote | undefined;
  if (!rc.coverPaise && s.costPaise > 0 && pre > s.costPaise * HOLD_FACTOR) {
    if (!rc.holdReason) {
      await db.update(schema.rtoCharges).set({ holdReason: `Courier took ${inr(pre + gst)} for the return, forward cost was ${inr(withGst(s.costPaise))}` }).where(eq(schema.rtoCharges.id, rc.id));
      await staffAlert("rto_charge_high", `RTO charge to check: AWB ${s.awb} — courier took ${inr(pre + gst)}, much more than the forward cost`, `/admin/rto-charges/?q=${s.awb}`);
    }
    return { delta: 0, held: true };
  }
  const final = customerRto({ costPre: pre, estimatePaise: rc.estimatePaise, markupBps: priced?.markup?.bps ?? 0, covered: rc.coverPaise > 0, fixedPrice: priced?.allin?.rtoIncluded === false && (priced.allin.rtoSellPaise ?? 0) > 0 });
  if (rc.finalPaise === final && rc.state === "reconciled") return { delta: 0, held: false };
  const r = await confirmRtoCharge(null, { shipmentId, finalPaise: final, gstPaise: final - preOf(final), source: "integration", reference: lines[lines.length - 1].id, reason: `Automatic: courier took ${inr(pre + gst)} for the return` });
  await audit({ actorKind: "system", orgId: s.orgId, action: "rto.auto_charge", targetType: "shipment", targetId: s.id, details: { awb: s.awb, courierPaise: pre + gst, finalPaise: final, walletDeltaPaise: r.walletDeltaPaise } });
  if (r.walletDeltaPaise) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: s.orgId, kind: "wallet", href: `/portal/orders/${o.id}/`,
    title: r.walletDeltaPaise > 0 ? `${o.orderNumber}: RTO charge ${inr(r.walletDeltaPaise)} deducted from your wallet (AWB ${s.awb} was returned)` : `${o.orderNumber}: RTO charge ${inr(-r.walletDeltaPaise)} returned to your wallet (AWB ${s.awb})` }).catch(() => null);
  return { delta: r.walletDeltaPaise, held: false };
}

export type RtoAutoResult = { checked: number; debited: number; debitedPaise: number; held: number; errors: string[] };

/** One automatic round. Each source and each return fails on its own; the next run tries again. */
export async function runRtoAuto(opts: { shipmozo?: boolean; fetchImpl?: typeof fetch } = {}): Promise<RtoAutoResult> {
  await sweepRtoCharges();
  const db = await getDb();
  const since = new Date(Date.now() - DAYS * 86400_000);
  const rows = await db.select({ rc: schema.rtoCharges, s: schema.shipments }).from(schema.rtoCharges).innerJoin(schema.shipments, eq(schema.shipments.id, schema.rtoCharges.shipmentId))
    .where(and(like(schema.shipments.status, "rto%"), eq(schema.shipments.bookingStatus, "confirmed"), gte(schema.shipments.createdAt, since)));
  const res: RtoAutoResult = { checked: rows.length, debited: 0, debitedPaise: 0, held: 0, errors: [] };
  const found = new Map<string, CourierLine[]>();
  const add = (id: string, l: CourierLine[]) => found.set(id, [...(found.get(id) ?? []), ...l]);
  const guard = async (what: string, f: () => Promise<void>) => { try { await f(); } catch (e) { res.errors.push(`${what}: ${(e as Error).message.slice(0, 200)}`); } };

  const extras: ExtraLine[] = [];
  await guard("Velocity", async () => readVelocity(rows, add));
  // the slow round (every 3 hours) also reads every other charge (rto/extra.ts)
  if (opts.shipmozo) await guard("Velocity other charges", async () => { extras.push(...(await readVelocityExtras(Math.floor(Date.now() / (3 * 3600_000))))); });
  if (opts.shipmozo) for (const account of SHIPMOZO_ADAPTERS) await guard(SHIPMOZO_NAME[account], async () => {
    // a return already settled from an uploaded passbook or bill is never settled again from the panel
    const mine = rows.filter((r) => r.s.provider === account && r.s.awb && !/^(psl|bill):/.test((r.rc.courierLines as CourierLine[])[0]?.id ?? ""));
    const { panelSession } = await import("@/server/weight/shipmozo-panel");
    const { passbookRows } = await import("@/server/shipments/partner-cancel");
    const sess = await panelSession(opts.fetchImpl ?? fetch, account);
    if ("error" in sess && sess.missing && account !== "shipmozo") return; // second account: its panel login is optional, uploads still work
    if ("error" in sess) throw new Error(sess.error);
    const book = await passbookRows(sess.token, DAYS + 2, opts.fetchImpl ?? fetch);
    const lines = shipmozoRtoLines(book);
    extras.push(...(await matchShipmozoExtras(book, account)));
    // Shipmozo gave a weight charge back: the customer gets it back
    const kept = shipmozoWeightKept(book);
    if (kept.size) for (const s of await db.select({ id: schema.shipments.id, awb: schema.shipments.awb }).from(schema.shipments).where(and(eq(schema.shipments.provider, account), inArray(sql`upper(${schema.shipments.awb})`, [...kept.keys()]))))
      await guard(`Weight refund ${s.awb}`, async () => { await courierGaveBack(s.id, kept.get(s.awb!.toUpperCase())!, "shipmozo_passbook"); });
    for (const { s } of mine) { const l = lines.get(s.awb!.toUpperCase()); if (l) add(s.id, l); }
  });
  await guard("Passbooks and bills", async () => readUploads(rows.filter((r) => !found.has(r.s.id)), add));

  for (const { s, rc } of rows) {
    const l = found.get(s.id) ?? [];
    if (!l.length && !(rc.courierLines as CourierLine[]).length) continue;
    await guard(`AWB ${s.awb}`, async () => {
      const r = await applyCourierLines(s.id, l);
      if (r.held) res.held++;
      if (r.delta) { res.debited++; res.debitedPaise += r.delta; }
    });
  }
  if (opts.shipmozo) await guard("Other charges", async () => { const r = await applyExtraLines(extras); res.debited += r.debited; res.debitedPaise += r.debitedPaise; res.held += r.held; });
  return res;
}

async function readVelocity(rows: Array<{ rc: Rc; s: Ship }>, add: (id: string, l: CourierLine[]) => void) {
  const mine = rows.filter((r) => r.s.provider === "velocity" && r.s.awb);
  if (!mine.length) return;
  const db = await getDb();
  const { velocityShippingCharges } = await import("@/server/providers/velocity");
  const { providerContext } = await import("@/server/providers/registry");
  const accts = await db.select().from(schema.providerAccounts).where(inArray(schema.providerAccounts.id, [...new Set(mine.map((r) => r.s.providerAccountId))]));
  // the day our wallet check first saw the RTO debit (Velocity's API gives no date on a charge)
  const seen = await db.select({ id: schema.partnerStatementLines.shipmentId, at: sql<string>`min(${schema.partnerStatementLines.at})` }).from(schema.partnerStatementLines)
    .where(and(inArray(schema.partnerStatementLines.shipmentId, mine.map((r) => r.s.id)), like(schema.partnerStatementLines.note, "RTO charge%"))).groupBy(schema.partnerStatementLines.shipmentId);
  for (const a of accts) {
    const ships = mine.filter((r) => r.s.providerAccountId === a.id);
    const r = await velocityShippingCharges(await providerContext(a), ships.map((x) => x.s.awb!));
    if (!r.ok) throw new Error(r.error.message);
    for (const c of r.value) {
      const s = ships.find((x) => x.s.awb!.toUpperCase() === c.awb.toUpperCase())?.s;
      if (!s || c.error || !c.rto.length) continue;
      const at = seen.find((x) => x.id === s.id)?.at;
      const day = (at ? new Date(at) : new Date()).toISOString();
      add(s.id, c.rto.map((l, i) => ({ id: `vel:${s.awb}:${l.event}:${i}`, at: l.at ?? day, prePaise: l.prePaise, gstPaise: withGst(l.prePaise) - l.prePaise, text: `Velocity ${l.event}` })));
    }
  }
}

/** Partners without a live source: RTO lines of an uploaded passbook, else of an imported courier bill (never both). */
async function readUploads(rows: Array<{ rc: Rc; s: Ship }>, add: (id: string, l: CourierLine[]) => void) {
  const mine = rows.filter((r) => r.s.provider !== "velocity" && r.s.provider !== "shipmozo" && !(r.rc.courierLines as CourierLine[])[0]?.id.startsWith("smz:"));
  if (!mine.length) return;
  const db = await getDb();
  const ids = mine.map((r) => r.s.id);
  const P = schema.partnerStatementLines, B = schema.courierBillLines;
  const up = await db.select().from(P).where(and(inArray(P.shipmentId, ids), inArray(P.verdict, ["ok", "refund"]), sql`${P.description} ~* '\\mrto\\M|return to origin'`, sql`coalesce(${P.description}, '') !~* '\\mcod\\M'`));
  const bills = await db.select({ l: B, kind: schema.courierBills.kind, at: schema.courierBills.docDate }).from(B).innerJoin(schema.courierBills, eq(schema.courierBills.id, B.billId))
    .where(and(inArray(B.shipmentId, ids), eq(B.chargeType, "rto")));
  for (const { s, rc } of mine) {
    const had = (rc.courierLines as CourierLine[])[0]?.id;
    const u = up.filter((x) => x.shipmentId === s.id), b = bills.filter((x) => x.l.shipmentId === s.id);
    if (u.length && !had?.startsWith("bill:")) add(s.id, u.map((x) => { const pre = preOf(Math.abs(x.amountPaise)), g = x.amountPaise < 0 ? 1 : -1; return { id: `psl:${x.id}`, at: x.at.toISOString(), prePaise: g * pre, gstPaise: g * (Math.abs(x.amountPaise) - pre), text: x.description ?? "RTO charge" }; }));
    else if (b.length && !had?.startsWith("psl:")) add(s.id, b.map((x) => { const g = x.kind === "credit_note" ? -1 : 1; return { id: `bill:${x.l.id}`, at: x.at.toISOString(), prePaise: g * x.l.taxablePaise, gstPaise: g * x.l.gstPaise, text: "RTO charge on the courier's bill" }; }));
  }
}
