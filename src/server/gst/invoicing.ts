import "server-only";
import { and, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { fromInclusive, stateCodeOf } from "@/lib/gst";
import type { PricedQuote } from "@/server/pricing/engine";
import type { DocLine } from "./posting";
import { chargedBps, configOn, serviceConfigs, type ServiceKey } from "@/server/fin/tax";

/**
 * Lines for a period invoice. Every billable item has a stable key (ship:<id>:<code>, rto:<id>, led:<ledgerId>) and
 * an item already on a posted invoice is never billed again — a retried job or a second click cannot double-bill.
 *  - Shipments booked in the period (confirmed): one line per priced component (freight, fuel, COD fee …).
 *  - RTO charges posted to the wallet in the period.
 *  - Non-shipment services debited from the wallet in the period (notification credits, Online Store plan / fees).
 *  - Service charges taken out of a COD payout: Online Store fee (cfee:<order>) and Early COD fee (ecod:<payout>).
 *  - Same Day deliveries with a final fare (sd:<order>).
 * COD principal is the customer's own money: it never becomes a line here.
 * Refundable deposits are not supplies and are never invoiced.
 */
export const CHARGE_TYPES: Record<string, string> = {
  forward: "Forward freight", fuel: "Fuel surcharge", cod: "COD handling fee", rto: "RTO", reverse: "Reverse pickup",
  weight: "Weight adjustment", other: "Other shipment services", non_shipment: "Non-shipment services",
};
const CODE_TYPE: Record<string, string> = { freight: "forward", fuel: "fuel", cod_fee: "cod", rto: "rto", reverse: "reverse" };
const NON_SHIPMENT: Record<string, string> = { credits_purchase: "Notification credits", store_plan: "Online Store plan", store_fee: "Online Store fee (delivered orders)" };
const LEDGER_SERVICE: Record<string, ServiceKey> = { credits_purchase: "notifications", store_plan: "subscription", store_fee: "store" };

/** Keys (and legacy refs) already on this customer's invoices. */
export async function invoicedKeys(orgId: string) {
  const db = await getDb();
  const docs = await db.select({ lines: schema.billingDocuments.lines }).from(schema.billingDocuments).where(and(eq(schema.billingDocuments.orgId, orgId), eq(schema.billingDocuments.kind, "invoice")));
  const keys = new Set<string>(), legacyRefs = new Set<string>();
  for (const d of docs) for (const l of (d.lines as DocLine[]) ?? []) { if (l.key) keys.add(l.key); else if (l.ref) legacyRefs.add(l.ref); if (l.shipmentId) legacyRefs.add(l.shipmentId); }
  return { keys, legacyRefs };
}

/** Split a booking's price into per-component lines that add up exactly to what the customer paid. */
export function shipmentLines(s: { id: string; awb: string | null; sellPaise: number; carrierName: string; serviceName: string }, p: PricedQuote | null | undefined, defaultBps: number): DocLine[] {
  const base = { awb: s.awb, shipmentId: s.id, ref: s.awb ?? s.id };
  const comps = (p?.lines ?? []).filter((l) => l.sellPreTax > 0);
  const subtotal = comps.reduce((t, l) => t + l.sellPreTax, 0);
  if (p && comps.length && subtotal + p.gst === s.sellPaise) {
    let gstLeft = p.gst;
    return comps.map((l, i) => {
      const g = i === comps.length - 1 ? gstLeft : Math.round((l.sellPreTax * p.gst) / subtotal);
      gstLeft -= g;
      const type = CODE_TYPE[l.code] ?? "other";
      return { ...base, key: `ship:${s.id}:${l.code}`, chargeType: type, description: `${l.label} — ${s.carrierName} ${s.serviceName}`.trim(), taxablePaise: l.sellPreTax, gstPaise: g, rateBps: p.gstBps };
    });
  }
  // FOD (receiver pays freight) or no saved breakdown: what the sender paid, tax-inclusive at the booking's rate
  const rate = p?.gstBps ?? defaultBps;
  const { taxablePaise, gstPaise } = fromInclusive(s.sellPaise, rate);
  return s.sellPaise > 0 ? [{ ...base, key: `ship:${s.id}`, chargeType: "forward", description: `Shipping — ${s.carrierName} ${s.serviceName}`.trim(), taxablePaise, gstPaise, rateBps: rate }] : [];
}

/**
 * scope "vishwaship" (default) = Vishwaship's own invoice to the customer: everything except shipments its franchise
 * bills (franchise billing model). scope "franchise" = the franchise's invoice: only those shipments (and their RTO);
 * non-shipment services (notification credits, Online Store) are always Vishwaship's.
 */
export async function collectInvoiceLines(orgId: string, from: Date, to: Date, defaultBps: number, scope: "vishwaship" | "franchise" = "vishwaship", franchiseId?: string) {
  const db = await getDb();
  const { keys, legacyRefs } = await invoicedKeys(orgId);
  const { shipmentBiller } = await import("@/server/franchise/billing");
  const lines: DocLine[] = [];
  let shipments = 0;
  const cfg = await serviceConfigs();
  const sacOf = (k: ServiceKey, at: Date) => configOn(cfg, k, at).sac;

  const ships = await db.select({ s: schema.shipments, q: schema.quotes }).from(schema.shipments).leftJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId))
    .where(and(eq(schema.shipments.orgId, orgId), gte(schema.shipments.createdAt, from), lte(schema.shipments.createdAt, to), eq(schema.shipments.bookingStatus, "confirmed"), ne(schema.shipments.status, "cancelled"))); // a cancelled parcel is never billed
  const biller = await shipmentBiller([...ships.map((x) => x.s), ...(await db.select({ franchiseId: schema.shipments.franchiseId, createdAt: schema.shipments.createdAt }).from(schema.shipments).innerJoin(schema.rtoCharges, eq(schema.rtoCharges.shipmentId, schema.shipments.id)).where(eq(schema.rtoCharges.orgId, orgId)))]);
  // the franchise that owned the shipment at booking bills it (franchise model), else Vishwaship
  const mine = (s: { franchiseId: string | null; createdAt: Date }) => { const b = biller(s); return scope === "franchise" ? !!b && b === franchiseId : !b; };
  for (const { s, q } of ships) {
    if (!mine(s)) continue;
    if (legacyRefs.has(s.id) || (s.awb && legacyRefs.has(s.awb))) continue; // on an invoice issued before line keys existed
    const ls = shipmentLines(s, q?.priced as PricedQuote | undefined, defaultBps).filter((l) => !keys.has(l.key!)).map((l) => ({ ...l, sac: sacOf("shipping", s.createdAt) }));
    if (ls.length) { lines.push(...ls); shipments++; }
  }

  const rto = await db.select({ r: schema.rtoCharges, awb: schema.shipments.awb, carrier: schema.shipments.carrierName, bookedAt: schema.shipments.createdAt, owner: schema.shipments.franchiseId }).from(schema.rtoCharges)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.rtoCharges.shipmentId))
    .where(and(eq(schema.rtoCharges.orgId, orgId), gte(schema.rtoCharges.updatedAt, from), lte(schema.rtoCharges.updatedAt, to)));
  for (const { r, awb, carrier, bookedAt, owner } of rto) {
    if (!mine({ franchiseId: owner, createdAt: bookedAt })) continue;
    const key = `rto:${r.id}`;
    if (r.chargedPaise <= 0 || keys.has(key)) continue;
    const gst = r.gstPaise != null && r.finalPaise === r.chargedPaise ? r.gstPaise : fromInclusive(r.chargedPaise, defaultBps).gstPaise;
    lines.push({ key, chargeType: "rto", awb, shipmentId: r.shipmentId, ref: awb ?? r.shipmentId, description: `RTO charge — ${carrier}`, taxablePaise: r.chargedPaise - gst, gstPaise: gst, rateBps: defaultBps, sac: sacOf("shipping", r.updatedAt) });
  }

  // any other courier charge debited in the period (rto/extra.ts)
  const X = schema.courierExtraCharges;
  const extra = await db.select({ x: X, awb: schema.shipments.awb, carrier: schema.shipments.carrierName, bookedAt: schema.shipments.createdAt, owner: schema.shipments.franchiseId }).from(X)
    .innerJoin(schema.shipments, eq(schema.shipments.id, X.shipmentId)).where(and(eq(X.orgId, orgId), eq(X.state, "charged"), gte(X.chargedAt, from), lte(X.chargedAt, to)));
  if (extra.length) {
    const billerX = await shipmentBiller(extra.map((e) => ({ franchiseId: e.owner, createdAt: e.bookedAt })));
    for (const { x, awb, carrier, bookedAt, owner } of extra) {
      const b = billerX({ franchiseId: owner, createdAt: bookedAt }), key = `extra:${x.id}`;
      if ((scope === "franchise" ? !(b && b === franchiseId) : !!b) || keys.has(key)) continue;
      const { taxablePaise, gstPaise } = fromInclusive(x.chargePaise, defaultBps);
      lines.push({ key, chargeType: "other", awb, shipmentId: x.shipmentId, ref: awb ?? x.shipmentId, description: `Additional courier charge — ${carrier}`, taxablePaise, gstPaise, rateBps: defaultBps, sac: sacOf("shipping", x.chargedAt ?? x.updatedAt) });
    }
  }

  const [w] = scope === "franchise" ? [] : await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  if (w) {
    const led = await db.select().from(schema.ledgerEntries).where(and(eq(schema.ledgerEntries.walletId, w.id), inArray(schema.ledgerEntries.kind, Object.keys(NON_SHIPMENT)), gte(schema.ledgerEntries.createdAt, from), lte(schema.ledgerEntries.createdAt, to)));
    for (const e of led) {
      const key = `led:${e.id}`;
      if (e.amountPaise >= 0 || keys.has(key)) continue;
      const c = configOn(cfg, LEDGER_SERVICE[e.kind], e.createdAt), bps = chargedBps(c);
      const { taxablePaise, gstPaise } = fromInclusive(-e.amountPaise, bps);
      lines.push({ key, chargeType: "non_shipment", service: c.service, sac: c.sac, ref: e.refId ?? e.id, description: e.memo || NON_SHIPMENT[e.kind], taxablePaise, gstPaise, rateBps: bps });
    }
  }
  if (scope !== "franchise") lines.push(...(await otherServiceLines(orgId, from, to, keys, cfg)));
  return { lines, shipments };
}

/** Service charges that never touch the wallet ledger as their own entry: taken from a COD payout, or Same Day deliveries. */
async function otherServiceLines(orgId: string, from: Date, to: Date, keys: Set<string>, cfg: Awaited<ReturnType<typeof serviceConfigs>>): Promise<DocLine[]> {
  const db = await getDb();
  const out: DocLine[] = [];
  const push = (key: string, service: ServiceKey, at: Date, gross: number, gst: number | null, ref: string, description: string) => {
    if (gross <= 0 || keys.has(key)) return;
    const c = configOn(cfg, service, at), bps = chargedBps(c), t = gst == null ? fromInclusive(gross, bps) : { taxablePaise: gross - gst, gstPaise: gst };
    out.push({ key, chargeType: "non_shipment", service, sac: c.sac, ref, description, ...t, rateBps: bps });
  };
  const O = schema.storeOrders;
  for (const o of await db.select({ id: O.id, number: O.number, fee: O.feePaise, gst: O.feeGstPaise, bps: O.feeBps, at: O.feeChargedAt }).from(O).where(and(eq(O.orgId, orgId), eq(O.feeVia, "cod"), gte(O.feeChargedAt, from), lte(O.feeChargedAt, to))))
    push(`cfee:${o.id}`, "store", o.at!, o.fee ?? 0, o.gst ?? 0, o.number, `Online Store fee${o.bps ? ` ${o.bps / 100}%` : ""} on delivered COD order ${o.number} (deducted from COD payout)`);
  const { earlyCodFees } = await import("@/server/fin/cod-fees");
  for (const f of await earlyCodFees({ orgId, from, to })) push(`ecod:${f.remittanceId}`, "early_cod", f.at, f.totalPaise, null, f.remittanceId, "Early COD fee (deducted from COD payout)");
  const D = schema.sameDayOrders;
  for (const o of await db.select({ id: D.id, number: D.number, charged: D.chargedPaise, at: D.updatedAt }).from(D).where(and(eq(D.orgId, orgId), eq(D.fareFinal, true), eq(D.mode, "live"), gte(D.updatedAt, from), lte(D.updatedAt, to))))
    push(`sd:${o.id}`, "same_day", o.at, o.charged, null, o.number, `Same Day delivery ${o.number}`);
  return out;
}

/** The posted invoice that billed a shipment (for linking a credit / debit note to its original invoice). */
export async function invoiceForShipment(orgId: string, shipmentId: string, awb: string | null) {
  const db = await getDb();
  const docs = await db.select({ id: schema.billingDocuments.id, lines: schema.billingDocuments.lines, docDate: schema.billingDocuments.docDate }).from(schema.billingDocuments)
    .where(and(eq(schema.billingDocuments.orgId, orgId), eq(schema.billingDocuments.kind, "invoice")));
  const hit = docs.find((d) => ((d.lines as DocLine[]) ?? []).some((l) => l.shipmentId === shipmentId || l.ref === shipmentId || (!!awb && l.ref === awb)));
  return hit?.id ?? null;
}

export { serviceOf, type Service } from "./sections";

/**
 * Issue Vishwaship's tax invoice for one customer and period (Admin → Generate, and the monthly run on the 1st).
 * Lines: every charge not already on an invoice (per AWB charge component, RTO, non-shipment services), each with its
 * own GST worked out from the tax-inclusive amount the customer paid, so the invoice's GST is exactly the GST charged.
 */
export async function generatePeriodInvoice(orgId: string, from: Date, to: Date, o: { actor: string | null; docDate?: Date }):
  Promise<{ ok: true; id: string; number: string; lines: number; shipments: number; taxablePaise: number; gstPaise: number; also: Array<{ id: string; number: string }> } | { ok: false; reason: "overlap" | "empty" }> {
  const db = await getDb();
  const D = schema.billingDocuments;
  const overlapping = and(eq(D.orgId, orgId), eq(D.kind, "invoice"), isNull(D.issuerFranchiseId), lte(D.periodFrom, to), gte(D.periodTo, from));
  if ((await db.select({ id: D.id }).from(D).where(overlapping)).length) return { ok: false, reason: "overlap" };
  const { getSetting } = await import("@/server/quotes/service");
  const gstBps = (await getSetting<number>("gst_bps", 1800)).value;
  const { lines: raw, shipments } = await collectInvoiceLines(orgId, from, to, gstBps);
  if (!raw.length) return { ok: false, reason: "empty" };
  const docDate = o.docDate ?? new Date();
  await (await import("@/server/fin/periods")).assertOpen(docDate);
  const { snapshotFor } = await import("./posting");
  const { nextDocNumber } = await import("@/server/billing");
  const { newId } = await import("@/server/util/ids");
  // one invoice, or one per place of supply when the CA chose "handover" for a customer without a GSTIN
  const groups = await posGroups(orgId, raw);
  const [w] = await db.select({ posted: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  let owed = Math.max(0, -(w?.posted ?? 0));
  const docs: Array<Omit<typeof D.$inferInsert, "number"> & { id: string; taxablePaise: number; gstPaise: number }> = [];
  for (const g of groups) {
    const snap = await snapshotFor(orgId, g.lines, docDate, g.pos);
    const taxable = g.lines.reduce((t, l) => t + l.taxablePaise, 0), gst = g.lines.reduce((t, l) => t + l.gstPaise, 0), total = taxable + gst;
    const cod = g.lines.filter((l) => /^(cfee|ecod):/.test(l.key ?? "")).reduce((t, l) => t + l.taxablePaise + l.gstPaise, 0);
    const due = Math.min(owed, total - cod);
    owed -= due;
    docs.push({ id: newId("doc"), orgId, kind: "invoice", docDate, periodFrom: from, periodTo: to, taxablePaise: taxable, gstPaise: gst, totalPaise: total, lines: snap.lines, createdBy: o.actor, settlement: { codPaise: cod, duePaise: due, walletPaise: total - cod - due }, ...snap.fields });
  }
  const numbers = await db.transaction(async (tx) => {
    // two clicks (or the monthly job and a click) at the same moment: the second one waits here and then sees the first invoice
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`period-invoice:${orgId}`}))`);
    if ((await tx.select({ id: D.id }).from(D).where(overlapping)).length) return null;
    const out: string[] = [];
    for (const d of docs) { const number = await nextDocNumber("invoice", docDate, tx); await tx.insert(D).values({ ...d, number }); out.push(number); }
    return out;
  });
  if (!numbers) return { ok: false, reason: "overlap" };
  return { ok: true, id: docs[0].id, number: numbers[0], lines: raw.length, shipments, taxablePaise: docs.reduce((t, d) => t + d.taxablePaise, 0), gstPaise: docs.reduce((t, d) => t + d.gstPaise, 0), also: docs.slice(1).map((d, i) => ({ id: d.id, number: numbers[i + 1] })) };
}

/**
 * Lines grouped by place of supply. Registered customers, and the billing-address treatment, give one group. With the CA's
 * "handover" choice, a customer without a GSTIN is billed per pickup State (IGST Act s.12(8)(b)); services other than
 * transport stay on the customer's address (s.12(2)).
 */
async function posGroups(orgId: string, lines: DocLine[]): Promise<Array<{ pos: string | null | undefined; lines: DocLine[] }>> {
  const { approvedChoice } = await import("@/server/fin/approvals");
  const db = await getDb();
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const { recipientOf, companyTax } = await import("./posting");
  if (!org || recipientOf(org).gstin || (await approvedChoice("unregistered_pos"))?.choice !== "handover") return [{ pos: undefined, lines }];
  const ids = [...new Set(lines.map((l) => l.shipmentId).filter((x): x is string => !!x))];
  const state = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 500)
    for (const r of await db.select({ id: schema.shipments.id, st: schema.warehouses.state }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).leftJoin(schema.warehouses, eq(schema.warehouses.id, schema.orders.warehouseId)).where(inArray(schema.shipments.id, ids.slice(i, i + 500)))) state.set(r.id, stateCodeOf(r.st));
  const own = recipientOf(org).state ?? (await companyTax()).state;
  const m = new Map<string | null, DocLine[]>();
  for (const l of lines) { const p = (l.shipmentId ? state.get(l.shipmentId) : null) ?? own; m.set(p, [...(m.get(p) ?? []), l]); }
  return [...m].map(([pos, ls]) => ({ pos, lines: ls })).sort((a, b) => b.lines.length - a.lines.length);
}
