import "server-only";
import { and, eq, gte, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { fromExclusive, fromInclusive, gstinState, isGstin } from "@/lib/gst";
import { companyTax, snapshotFrom, type DocLine } from "@/server/gst/posting";
import { FranchiseError, getFranchise, type Franchise } from "./service";

/**
 * Franchise billing model (owner 2026-11-29): "Vishwaship invoices the franchise; the franchise invoices its customer."
 *
 * For a franchise switched to model "franchise", every shipment of its customers booked from `billing_from` (and after
 * the customer joined) is billed in two steps:
 *   1. Franchise → customer: a GST tax invoice under the franchise's GSTIN and own number series (PREFIX/2627/0001),
 *      for what the customer was charged (same lines as Vishwaship's own invoice: freight, fuel, COD fee, RTO …).
 *   2. Vishwaship → franchise: a GST tax invoice in Vishwaship's series for the franchise's buy price of the same
 *      shipments (courier cost + base markup), RTO at what the customer was charged (passed through, no margin).
 * Weight-discrepancy debit / credit notes follow the same two steps.
 * Money: the customer still pays into their Vishwaship wallet (Vishwaship collects for the franchise — no credit risk);
 * the franchise is paid its margin plus the GST on it in the monthly statement, so it can pay its own GST
 * (its output GST minus the input credit on Vishwaship's invoice).
 * Vishwaship's GST report counts only Vishwaship's own documents (incl. its invoices to franchises), never the
 * franchise's invoices to customers.
 */
export type BillingModel = "vishwaship" | "franchise";

/**
 * From when this franchise bills its own customers (null = Vishwaship bills them). Which shipments are the franchise's
 * is fixed at booking (shipments.franchise_id), so a customer who moves keeps old shipments with the old owner.
 */
export function franchiseBillingStart(f: Pick<Franchise, "billingModel" | "billingFrom" | "status"> | null | undefined) {
  return f && f.billingModel === "franchise" && f.billingFrom ? f.billingFrom : null;
}

/** Is this shipment billed by its franchise (and which one)? */
export async function shipmentBiller(ships: Array<{ franchiseId: string | null; createdAt: Date }>) {
  const ids = [...new Set(ships.map((s) => s.franchiseId).filter((x): x is string => !!x))];
  const db = await getDb();
  const frs = ids.length ? await db.select().from(schema.franchises).where(inArray(schema.franchises.id, ids)) : [];
  return (s: { franchiseId: string | null; createdAt: Date }) => {
    const f = frs.find((x) => x.id === s.franchiseId);
    const start = franchiseBillingStart(f);
    return f && start && s.createdAt >= start ? f.id : null;
  };
}

// ---------------- admin: switch the model ----------------
export const BillingInput = z.object({
  model: z.enum(["vishwaship", "franchise"]),
  legalName: z.string().trim().max(120).optional().transform((v) => v || null),
  prefix: z.string().trim().toUpperCase().optional().transform((v) => v || null)
    .refine((v) => !v || /^[A-Z][A-Z0-9]{1,4}$/.test(v), "Invoice prefix: 2 to 5 letters / digits, starting with a letter (e.g. NGP1)")
    .refine((v) => !v || !/^VS/.test(v), "The prefix cannot start with VS (Vishwaship's own series)"),
  from: z.string().optional().transform((v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00+05:30`) : null)),
});

/**
 * Switch a franchise between "Vishwaship invoices the customers" and "the franchise invoices its customers".
 * The franchise model needs the franchise's GSTIN, legal name and a unique prefix. It starts on a date (default: the
 * first day of next month, IST), so a month is never split between two suppliers by accident.
 */
export async function saveBillingSettings(actor: string, franchiseId: string, input: z.input<typeof BillingInput>) {
  const f = await getFranchise(franchiseId);
  if (!f) throw new FranchiseError("Franchise not found");
  const p = BillingInput.safeParse(input);
  if (!p.success) throw new FranchiseError(p.error.issues[0].message);
  const v = p.data;
  const db = await getDb();
  if (v.model === "franchise") {
    if (!isGstin(f.gstin)) throw new FranchiseError("Add the franchise's GSTIN first (franchise details) — its customers' invoices need it");
    if (!v.legalName) throw new FranchiseError("Enter the franchise's legal name as on its GST registration");
    if (!v.prefix) throw new FranchiseError("Choose an invoice number prefix");
    const [taken] = await db.select({ id: schema.franchises.id }).from(schema.franchises).where(and(eq(schema.franchises.invoicePrefix, v.prefix), ne(schema.franchises.id, f.id)));
    if (taken) throw new FranchiseError("Another franchise already uses this prefix");
  }
  let from: Date | null = null;
  if (v.model === "franchise") {
    const ist = new Date(Date.now() + 5.5 * 3600_000);
    const nextMonth = new Date(`${new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)}T00:00:00+05:30`);
    from = v.from ?? (f.billingModel === "franchise" && f.billingFrom ? f.billingFrom : nextMonth);
    // never back-date over shipments Vishwaship has already invoiced
    const [last] = await db.select({ at: sql<Date | null>`max(${schema.billingDocuments.periodTo})` }).from(schema.billingDocuments)
      .innerJoin(schema.orgs, eq(schema.orgs.id, schema.billingDocuments.orgId))
      .where(and(eq(schema.orgs.franchiseId, f.id), eq(schema.billingDocuments.kind, "invoice"), sql`${schema.billingDocuments.issuerFranchiseId} is null`));
    if (last?.at && from <= new Date(last.at)) throw new FranchiseError(`Vishwaship has already invoiced this franchise's customers up to ${new Date(last.at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}. Pick a later start date.`);
  }
  await db.update(schema.franchises).set({ billingModel: v.model, billingFrom: from, legalName: v.legalName ?? f.legalName, invoicePrefix: v.prefix ?? f.invoicePrefix, updatedAt: new Date() }).where(eq(schema.franchises.id, f.id));
  await audit({ actorUserId: actor, actorKind: "staff", action: "franchise.billing_model", targetType: "franchise", targetId: f.id, details: { model: v.model, from: from?.toISOString() ?? null, prefix: v.prefix } });
}

// ---------------- numbering ----------------
/** Franchise's own series: PREFIX/2627/0001 (invoice), PREFIXC/… (credit note), PREFIXD/… (debit note) — at most 16 characters. */
export async function franchiseDocNumber(prefix: string, kind: "invoice" | "credit_note" | "debit_note", at = new Date(), q?: import("@/server/fin/sequence").Q) {
  const ist = new Date(at.getTime() + 5.5 * 3600_000);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  const head = `${prefix}${kind === "invoice" ? "" : kind === "credit_note" ? "C" : "D"}/${String(y).slice(2)}${String(y + 1).slice(2)}/`;
  const db = q ?? (await getDb());
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.billingDocuments).where(sql`${schema.billingDocuments.number} like ${head + "%"}`);
  return `${head}${String((r?.n ?? 0) + 1).padStart(4, "0")}`;
}

const addrText = (a: unknown) => { const x = (a ?? {}) as Record<string, string>; return [x.line1, x.line2, x.city, x.state, x.pincode].filter(Boolean).join(", "); };
const supplierOf = (f: Franchise) => ({ gstin: f.gstin ?? "", state: gstinState(f.gstin), sac: "996812", name: f.legalName || f.businessName, address: addrText(f.address) });
const recipientFranchise = (f: Franchise) => ({ businessName: f.legalName || f.businessName, gstin: f.gstin, address: { state: (f.address as { state?: string } | null)?.state ?? "" } });

/** Insert a document, retrying the number once if two posts raced for it. */
async function insertDoc(values: typeof schema.billingDocuments.$inferInsert, nextNumber: (q: import("@/server/fin/sequence").Q) => Promise<string>) {
  const db = await getDb();
  await (await import("@/server/fin/periods")).assertOpen(values.docDate);
  for (let i = 0; i < 3; i++) {
    try { await db.transaction(async (tx) => { await tx.insert(schema.billingDocuments).values({ ...values, number: await nextNumber(tx) }); }); return; }
    catch (e) { if (i === 2 || !/unique|duplicate/i.test(String((e as Error).message) + String((e as { cause?: { message?: string } }).cause?.message ?? ""))) throw e; }
  }
}

/** Month "YYYY-MM" → IST start / end. */
export function monthRange(period: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new FranchiseError("Choose a month");
  const [y, m] = period.split("-").map(Number);
  const from = new Date(`${period}-01T00:00:00+05:30`);
  const to = new Date(new Date(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01T00:00:00+05:30`).getTime() - 1);
  return { from, to };
}

// ---------------- 1. franchise → its customers ----------------
/**
 * The franchise's tax invoices to each of its customers for a month (one per customer with something billable).
 * Lines = what the customer was charged for shipments the franchise bills (never re-billing an invoiced line).
 */
export async function issueCustomerInvoices(actor: { userId: string; kind: "staff" | "franchise" }, franchiseId: string, period: string) {
  const f = await getFranchise(franchiseId);
  if (!f || f.billingModel !== "franchise" || !f.invoicePrefix || !isGstin(f.gstin)) throw new FranchiseError("This franchise does not invoice its customers (billing model is Vishwaship)");
  const { from, to } = monthRange(period);
  if (to.getTime() > Date.now()) throw new FranchiseError("Invoices are made after the month ends");
  const db = await getDb();
  const { getSetting } = await import("@/server/quotes/service");
  const { collectInvoiceLines } = await import("@/server/gst/invoicing");
  const bps = (await getSetting<number>("gst_bps", 1800)).value;
  // every customer with a shipment this franchise owns (also customers who have since moved away)
  const orgIds = (await db.selectDistinct({ id: schema.shipments.orgId }).from(schema.shipments).where(and(eq(schema.shipments.franchiseId, f.id), lte(schema.shipments.createdAt, to)))).map((r) => r.id);
  const orgs = orgIds.length ? await db.select().from(schema.orgs).where(inArray(schema.orgs.id, orgIds)) : [];
  const sup = supplierOf(f);
  let made = 0;
  for (const o of orgs) {
    const { lines } = await collectInvoiceLines(o.id, from, to, bps, "franchise", f.id);
    if (!lines.length) continue;
    const docDate = new Date();
    const snap = snapshotFrom(sup, o, lines, docDate);
    const taxable = lines.reduce((t, l) => t + l.taxablePaise, 0), gst = lines.reduce((t, l) => t + l.gstPaise, 0);
    await insertDoc({ id: newId("doc"), orgId: o.id, issuerFranchiseId: f.id, supplierName: sup.name, supplierAddress: sup.address, kind: "invoice", number: "", docDate, periodFrom: from, periodTo: to,
      taxablePaise: taxable, gstPaise: gst, totalPaise: taxable + gst, lines: snap.lines, createdBy: actor.userId, ...snap.fields }, (q) => franchiseDocNumber(f.invoicePrefix!, "invoice", docDate, q));
    await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: o.id, kind: "billing", title: `Invoice from ${sup.name} for ${period}`, href: "/portal/billing/invoices/" });
    made++;
  }
  await audit({ actorUserId: actor.userId, actorKind: actor.kind, action: "franchise.customer_invoices", targetType: "franchise", targetId: f.id, details: { period, invoices: made } });
  return made;
}

// ---------------- 2. Vishwaship → franchise ----------------
/** Keys already on Vishwaship's invoices / notes to this franchise. */
async function franchiseInvoicedKeys(franchiseId: string) {
  const db = await getDb();
  const docs = await db.select({ lines: schema.billingDocuments.lines }).from(schema.billingDocuments).where(eq(schema.billingDocuments.recipientFranchiseId, franchiseId));
  return new Set(docs.flatMap((d) => ((d.lines as DocLine[]) ?? []).map((l) => l.key).filter((k): k is string => !!k)));
}

/** Lines for Vishwaship's invoice to a franchise: its buy price of each franchise-billed shipment, and RTO passed through. */
export async function franchisePurchaseLines(f: Franchise, from: Date, to: Date, bps: number) {
  const db = await getDb();
  const { splitShipment } = await import("./pnl");
  const done = await franchiseInvoicedKeys(f.id);
  const lines: DocLine[] = [];
  const ships = await db.select({ s: schema.shipments, q: schema.quotes.priced, o: schema.orgs }).from(schema.shipments)
    .innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId)).innerJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId))
    .where(and(eq(schema.shipments.franchiseId, f.id), eq(schema.shipments.bookingStatus, "confirmed"), gte(schema.shipments.createdAt, from), lte(schema.shipments.createdAt, to)));
  for (const { s, q, o } of ships) {
    const start = franchiseBillingStart(f);
    if (!start || s.createdAt < start) continue;
    const key = `fbuy:${s.id}`;
    if (done.has(key)) continue;
    const buy = splitShipment(q as never, s, f.baseMarkupBps).buyPaise;
    if (buy <= 0) continue;
    const { gstPaise } = fromExclusive(buy, bps);
    lines.push({ key, chargeType: "forward", awb: s.awb, shipmentId: s.id, ref: s.awb ?? s.id, description: `Courier service (franchise price) — ${s.carrierName} ${s.serviceName} — ${o.businessName}`.trim(), taxablePaise: buy, gstPaise, rateBps: bps });
  }
  const rto = await db.select({ r: schema.rtoCharges, s: schema.shipments, o: schema.orgs }).from(schema.rtoCharges)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.rtoCharges.shipmentId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.rtoCharges.orgId))
    .where(and(eq(schema.shipments.franchiseId, f.id), gte(schema.rtoCharges.updatedAt, from), lte(schema.rtoCharges.updatedAt, to)));
  for (const { r, s, o } of rto) {
    const start = franchiseBillingStart(f);
    const key = `frto:${r.id}`;
    if (!start || s.createdAt < start || r.chargedPaise <= 0 || done.has(key)) continue;
    const gst = r.gstPaise != null && r.finalPaise === r.chargedPaise ? r.gstPaise : fromInclusive(r.chargedPaise, bps).gstPaise;
    lines.push({ key, chargeType: "rto", awb: s.awb, shipmentId: s.id, ref: s.awb ?? s.id, description: `RTO charge — ${s.carrierName} — ${o.businessName}`, taxablePaise: r.chargedPaise - gst, gstPaise: gst, rateBps: bps });
  }
  const X = schema.courierExtraCharges;
  for (const { x, s, o } of await db.select({ x: X, s: schema.shipments, o: schema.orgs }).from(X).innerJoin(schema.shipments, eq(schema.shipments.id, X.shipmentId)).innerJoin(schema.orgs, eq(schema.orgs.id, X.orgId))
    .where(and(eq(schema.shipments.franchiseId, f.id), eq(X.state, "charged"), gte(X.chargedAt, from), lte(X.chargedAt, to)))) {
    const start = franchiseBillingStart(f), key = `fextra:${x.id}`;
    if (!start || s.createdAt < start || done.has(key)) continue;
    const { taxablePaise, gstPaise } = fromInclusive(x.chargePaise, bps);
    lines.push({ key, chargeType: "other", awb: s.awb, shipmentId: s.id, ref: s.awb ?? s.id, description: `Additional courier charge — ${s.carrierName} — ${o.businessName}`, taxablePaise, gstPaise, rateBps: bps });
  }
  return lines;
}

/** Vishwaship's tax invoice to one franchise (or all franchise-model franchises) for a month. */
export async function issueFranchisePurchaseInvoices(actor: string, period: string, franchiseId?: string) {
  const { from, to } = monthRange(period);
  if (to.getTime() > Date.now()) throw new FranchiseError("Invoices are made after the month ends");
  const db = await getDb();
  const { getSetting } = await import("@/server/quotes/service");
  const { nextDocNumber } = await import("@/server/billing");
  const bps = (await getSetting<number>("gst_bps", 1800)).value;
  const company = await companyTax();
  const frs = await db.select().from(schema.franchises).where(and(eq(schema.franchises.billingModel, "franchise"), isNotNull(schema.franchises.billingFrom), franchiseId ? eq(schema.franchises.id, franchiseId) : undefined));
  let made = 0;
  for (const f of frs) {
    const lines = await franchisePurchaseLines(f, from, to, bps);
    if (!lines.length) continue;
    const docDate = new Date();
    const snap = snapshotFrom(company, recipientFranchise(f), lines, docDate);
    const taxable = lines.reduce((t, l) => t + l.taxablePaise, 0), gst = lines.reduce((t, l) => t + l.gstPaise, 0);
    await insertDoc({ id: newId("doc"), orgId: null, recipientFranchiseId: f.id, kind: "invoice", number: "", docDate, periodFrom: from, periodTo: to,
      taxablePaise: taxable, gstPaise: gst, totalPaise: taxable + gst, lines: snap.lines, createdBy: actor, ...snap.fields }, (q) => nextDocNumber("invoice", docDate, q));
    await audit({ actorUserId: actor, actorKind: "staff", action: "franchise.purchase_invoice", targetType: "franchise", targetId: f.id, details: { period, taxablePaise: taxable, gstPaise: gst } });
    made++;
  }
  return made;
}

// ---------------- weight notes, both steps ----------------
/**
 * A weight-discrepancy debit / credit note on a franchise-billed shipment: the franchise's note to its customer and
 * Vishwaship's matching note to the franchise (same amount — weight charges are passed through). Returns false when
 * the shipment is not franchise-billed (Vishwaship issues its own note as before).
 */
export async function franchiseNotes(a: { orgId: string; shipmentId: string; kind: "credit_note" | "debit_note"; totalPaise: number; reason: string; refType: string; refId: string; actor?: string | null }) {
  const db = await getDb();
  const [s] = await db.select({ s: schema.shipments, o: schema.orgs }).from(schema.shipments).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId)).where(eq(schema.shipments.id, a.shipmentId));
  if (!s?.s.franchiseId) return false;
  const f = await getFranchise(s.s.franchiseId);
  const start = franchiseBillingStart(f);
  if (!f || !start || s.s.createdAt < start || !f.invoicePrefix) return false;
  const { getSetting } = await import("@/server/quotes/service");
  const { nextDocNumber } = await import("@/server/billing");
  const bps = (await getSetting<number>("gst_bps", 1800)).value;
  const { taxablePaise, gstPaise } = fromInclusive(a.totalPaise, bps);
  const line: DocLine = { description: a.reason, ref: s.s.awb ?? s.s.id, taxablePaise, gstPaise, rateBps: bps, chargeType: "weight", awb: s.s.awb, shipmentId: s.s.id, key: `${a.kind}:${a.refType}:${a.refId}` };
  const docDate = new Date();
  const [inv] = await db.select({ id: schema.billingDocuments.id }).from(schema.billingDocuments)
    .where(and(eq(schema.billingDocuments.orgId, a.orgId), eq(schema.billingDocuments.issuerFranchiseId, f.id), eq(schema.billingDocuments.kind, "invoice"), sql`${schema.billingDocuments.lines}::text like ${`%${s.s.id}%`}`)).limit(1);
  const sup = supplierOf(f);
  const toCustomer = snapshotFrom(sup, s.o, [line], docDate);
  await insertDoc({ id: newId("doc"), orgId: a.orgId, issuerFranchiseId: f.id, supplierName: sup.name, supplierAddress: sup.address, kind: a.kind, number: "", docDate, taxablePaise, gstPaise, totalPaise: a.totalPaise,
    reason: a.reason, refType: a.refType, refId: a.refId, lines: toCustomer.lines, createdBy: a.actor ?? null, originalDocId: inv?.id ?? null, ...toCustomer.fields }, (q) => franchiseDocNumber(f.invoicePrefix!, a.kind, docDate, q));
  const toFranchise = snapshotFrom(await companyTax(), recipientFranchise(f), [{ ...line, key: `f${line.key}` }], docDate);
  await insertDoc({ id: newId("doc"), orgId: null, recipientFranchiseId: f.id, kind: a.kind, number: "", docDate, taxablePaise, gstPaise, totalPaise: a.totalPaise,
    reason: `${a.reason} (${s.o.businessName})`, refType: a.refType, refId: a.refId, lines: toFranchise.lines, createdBy: a.actor ?? null, ...toFranchise.fields }, (q) => nextDocNumber(a.kind, docDate, q));
  return true;
}

// ---------------- lists ----------------
export async function franchiseDocuments(franchiseId: string, side: "issued" | "received", limit = 200) {
  const db = await getDb();
  return db.select({ d: schema.billingDocuments, customer: schema.orgs.businessName }).from(schema.billingDocuments).leftJoin(schema.orgs, eq(schema.orgs.id, schema.billingDocuments.orgId))
    .where(side === "issued" ? eq(schema.billingDocuments.issuerFranchiseId, franchiseId) : eq(schema.billingDocuments.recipientFranchiseId, franchiseId))
    .orderBy(sql`${schema.billingDocuments.docDate} desc`).limit(limit);
}

/** One document the franchise may open: one it issued, or one Vishwaship issued to it. */
export async function franchiseDocument(franchiseId: string, id: string) {
  const db = await getDb();
  const [d] = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.id, id));
  return d && (d.issuerFranchiseId === franchiseId || d.recipientFranchiseId === franchiseId) ? d : null;
}


/** PDF of a franchise document (issued by or to a franchise), with the right supplier on it. */
export async function franchiseDocPdf(d: typeof schema.billingDocuments.$inferSelect) {
  const { docTax } = await import("@/server/gst/posting");
  const { documentPdf } = await import("@/server/gst/pdf");
  const company = await companyTax();
  const db = await getDb();
  const [orig] = d.originalDocId ? await db.select({ number: schema.billingDocuments.number }).from(schema.billingDocuments).where(eq(schema.billingDocuments.id, d.originalDocId)) : [];
  const tax = docTax(d, company, { businessName: d.recipientName ?? "", gstin: d.recipientGstin, address: null });
  const [org] = d.orgId ? await db.select({ merchantId: schema.orgs.merchantId }).from(schema.orgs).where(eq(schema.orgs.id, d.orgId)) : [];
  return documentPdf({ ...d, merchantId: org?.merchantId, tax, originalNumber: orig?.number ?? null }, company);
}
