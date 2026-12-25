import "server-only";
import { and, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { formatINR } from "@/lib/money";
import { stateName } from "@/lib/gst";
import { newId } from "@/server/util/ids";
import { generatePeriodInvoice } from "./invoicing";

/**
 * Monthly tax invoice (owner 2026-12-12): on the 1st of every month (India time) each seller gets ONE tax invoice for
 * the month that just ended — every AWB booked in it (freight, fuel, COD fee …), RTO charges and other services
 * (WhatsApp notifications, Online Store) — dated the last day of that month, so it falls in that month's GST return.
 * It is emailed to the seller with the PDF and the AWB-details Excel, and shows in Billing → Invoices.
 * Safe to run again: a customer whose month already has an invoice is skipped, and nothing is ever billed twice.
 * Months before AUTO_FROM are not invoiced automatically (Admin → Invoices & Notes → Generate covers them).
 */
export const AUTO_FROM = "2026-12";

/** The calendar month before `now` in India time: inclusive bounds and its YYYY-MM key. */
export function previousMonth(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const y = ist.getUTCFullYear(), m = ist.getUTCMonth(); // current IST month (0-based)
  const py = m === 0 ? y - 1 : y, pm = m === 0 ? 11 : m - 1;
  const mm = String(pm + 1).padStart(2, "0");
  const last = new Date(Date.UTC(py, pm + 1, 0)).getUTCDate();
  return {
    key: `${py}-${mm}`,
    from: new Date(`${py}-${mm}-01T00:00:00+05:30`),
    to: new Date(`${py}-${mm}-${String(last).padStart(2, "0")}T23:59:59.999+05:30`),
    label: new Date(Date.UTC(py, pm, 15)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

/** Customers with anything billable in the period: confirmed shipments, RTO charges, or non-shipment services. */
export async function candidates(from: Date, to: Date) {
  const db = await getDb();
  const ids = new Set<string>();
  for (const r of await db.selectDistinct({ id: schema.shipments.orgId }).from(schema.shipments).where(and(eq(schema.shipments.bookingStatus, "confirmed"), ne(schema.shipments.status, "cancelled"), gte(schema.shipments.createdAt, from), lte(schema.shipments.createdAt, to)))) ids.add(r.id);
  for (const r of await db.selectDistinct({ id: schema.rtoCharges.orgId }).from(schema.rtoCharges).where(and(gte(schema.rtoCharges.updatedAt, from), lte(schema.rtoCharges.updatedAt, to)))) ids.add(r.id);
  for (const r of await db.selectDistinct({ id: schema.courierExtraCharges.orgId }).from(schema.courierExtraCharges).where(and(eq(schema.courierExtraCharges.state, "charged"), gte(schema.courierExtraCharges.chargedAt, from), lte(schema.courierExtraCharges.chargedAt, to)))) ids.add(r.id);
  for (const r of await db.selectDistinct({ id: schema.wallets.orgId }).from(schema.ledgerEntries).innerJoin(schema.wallets, eq(schema.wallets.id, schema.ledgerEntries.walletId))
    .where(and(inArray(schema.ledgerEntries.kind, ["credits_purchase", "store_plan", "store_fee"]), gte(schema.ledgerEntries.createdAt, from), lte(schema.ledgerEntries.createdAt, to)))) if (r.id) ids.add(r.id);
  // fees taken from COD payouts and Same Day deliveries
  for (const r of await db.selectDistinct({ id: schema.storeOrders.orgId }).from(schema.storeOrders).where(and(eq(schema.storeOrders.feeVia, "cod"), gte(schema.storeOrders.feeChargedAt, from), lte(schema.storeOrders.feeChargedAt, to)))) ids.add(r.id);
  for (const r of await db.selectDistinct({ id: schema.codRemittances.orgId }).from(schema.codRemittances).where(and(eq(schema.codRemittances.earlyCod, true), eq(schema.codRemittances.status, "paid"), gte(schema.codRemittances.paidAt, from), lte(schema.codRemittances.paidAt, to)))) ids.add(r.id);
  for (const r of await db.selectDistinct({ id: schema.sameDayOrders.orgId }).from(schema.sameDayOrders).where(and(eq(schema.sameDayOrders.fareFinal, true), gte(schema.sameDayOrders.updatedAt, from), lte(schema.sameDayOrders.updatedAt, to)))) ids.add(r.id);
  return [...ids];
}

/** Hourly check: from the 1st, queue one job per customer for last month (each job issues that customer's invoice). */
export async function runMonthlyInvoices(now = new Date()) {
  const { companyTax } = await import("./posting");
  if (!(await companyTax()).autoMonthlyInvoice) return { skipped: "Monthly invoices are switched off", queued: 0 };
  const p = previousMonth(now);
  if (p.key < AUTO_FROM) return { skipped: `Automatic invoices start with ${AUTO_FROM}`, queued: 0 };
  // statutory billing starts only after the CA's approvals and the owner's switch (Admin → GST Accounts → CA approvals)
  const { liveState, alertOnce, TOPICS } = await import("@/server/fin/approvals");
  const live = await liveState();
  if (!live.on) {
    const day = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
    await alertOnce(`monthly_wait:${day}`, `${p.label} invoices are waiting: ${live.missing.length ? `CA approval needed for ${live.missing.map((m) => TOPICS[m].title).join(", ")}` : "switch on live billing"}`, "/admin/gst-accounts/?tab=approvals");
    return { skipped: "Waiting for CA approval", queued: 0 };
  }
  const { getSetting } = await import("@/server/quotes/service");
  const doneKey = `monthly_invoices:${p.key}`;
  if ((await getSetting<{ at?: string } | null>(doneKey, null)).value?.at) return { skipped: "Already queued", queued: 0 };
  const { enqueue } = await import("@/server/jobs/runner");
  const orgs = await candidates(p.from, p.to);
  for (const orgId of orgs) await enqueue("billing.monthly_org", { orgId, month: p.key }, { dedupeKey: `billing.monthly_org:${p.key}:${orgId}` });
  const db = await getDb();
  const value = { at: new Date().toISOString(), customers: orgs.length };
  await db.insert(schema.pricingSettings).values({ key: doneKey, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  const { audit } = await import("@/server/audit");
  await audit({ actorKind: "system", action: "billing.monthly_invoices", details: { month: p.key, customers: orgs.length } });
  return { month: p.key, queued: orgs.length };
}

/** One customer's invoice for a month (YYYY-MM). Already invoiced / nothing billable → nothing happens. */
export async function monthlyInvoiceFor(orgId: string, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) return { ok: false as const, reason: "bad month" };
  const [y, m] = month.split("-").map(Number);
  const p = previousMonth(new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 10)));
  const { approvedChoice } = await import("@/server/fin/approvals");
  const r = await generatePeriodInvoice(orgId, p.from, p.to, { actor: null, docDate: (await approvedChoice("invoice_date"))?.choice === "issue_date" ? new Date() : p.to });
  if (!r.ok) return r;
  const db = await getDb();
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId, kind: "billing", title: `${p.label} tax invoice ${r.number} issued: ${formatINR(r.taxablePaise + r.gstPaise)}`, href: `/portal/billing/document/${r.id}/` });
  const { enqueue } = await import("@/server/jobs/runner");
  for (const id of [r.id, ...r.also.map((x) => x.id)]) await enqueue("billing.invoice_email", { docId: id }, { dedupeKey: `billing.invoice_email:${id}` });
  return r;
}

/** Email one issued invoice to the seller (PDF + AWB Excel attached, link to the invoice and the ZIP). */
export async function sendInvoiceEmail(docId: string, again?: string): Promise<{ status: string; error?: string }> {
  const { documentById } = await import("./reports");
  const doc = await documentById(docId);
  if (!doc?.orgId || doc.kind !== "invoice" || doc.issuerFranchiseId) return { status: "skipped", error: "Not a Vishwaship invoice to a customer" };
  const { clientEmail } = await import("@/server/client-email");
  const to = await clientEmail(doc.orgId);
  if (!to) return { status: "skipped", error: "Customer has no email" };
  const { sendEmail } = await import("@/server/email/service");
  const r = await sendEmail({
    event: "gst_invoice_issued", to, toKind: "client", orgId: doc.orgId, dedupeKey: `gst_invoice_issued:${doc.id}${again ? `:${again}` : ""}`,
    vars: await invoiceEmailVars(doc.id), attachments: await invoiceAttachments(doc.id),
  });
  return { status: r.status, error: r.error };
}

const day = (d: Date | null) => (d ? d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "");
export async function invoiceEmailVars(docId: string): Promise<Record<string, string>> {
  const { documentById } = await import("./reports");
  const doc = (await documentById(docId))!;
  const { sections, splitLines } = await import("./sections");
  const secs = sections(splitLines((doc.lines as never[]) ?? [], { supplierState: doc.supplierState, pos: doc.tax.placeOfSupply, rateBps: doc.rateBps }));
  const app = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const awbs = secs.filter((s) => s.service === "shipping").reduce((t, s) => t + s.awbs, 0);
  return {
    document_id: doc.id, customer_name: doc.tax.recipientName ?? "", invoice_number: doc.number, invoice_date: day(doc.docDate),
    period: doc.periodFrom ? `${day(doc.periodFrom)} – ${day(doc.periodTo)}` : day(doc.docDate), awb_count: String(awbs),
    services: secs.map((s) => `${s.title}${s.service === "shipping" ? ` (${s.awbs} AWBs)` : ""}: ${formatINR(s.taxablePaise + s.gstPaise)}`).join("\n"),
    taxable: formatINR(doc.taxablePaise), gst: formatINR(doc.gstPaise), total: formatINR(doc.totalPaise),
    awb_link: `${app}/api/portal/billing/gst/document/${doc.id}/awb`, tracking_link: `${app}/portal/billing/document/${doc.id}/`,
    details_title: "Tax invoice summary",
    details_block: [
      `Invoice no.: ${doc.number}`, `Invoice date: ${day(doc.docDate)}`, `Period: ${doc.periodFrom ? `${day(doc.periodFrom)} – ${day(doc.periodTo)}` : day(doc.docDate)}`,
      `Billed to: ${doc.tax.recipientName ?? ""}`, `Your GSTIN: ${doc.tax.recipientGstin ?? "Not given (add it in Profile → GST billing details)"}`,
      `Supplier GSTIN: ${doc.tax.supplierGstin ?? ""}`, `Place of supply: ${doc.tax.placeOfSupply ? `${stateName(doc.tax.placeOfSupply)} (${doc.tax.placeOfSupply})` : ""}`, `SAC: ${doc.tax.sac}`,
      `Taxable value: ${formatINR(doc.taxablePaise)}`,
      ...(doc.tax.igstPaise ? [`IGST: ${formatINR(doc.tax.igstPaise)}`] : [`CGST: ${formatINR(doc.tax.cgstPaise)}`, `${doc.tax.utgstPaise ? "UTGST" : "SGST"}: ${formatINR(doc.tax.sgstPaise + doc.tax.utgstPaise)}`]),
      `Invoice total: ${formatINR(doc.totalPaise)}`,
    ].join("\n"),
  };
}
export async function invoiceAttachments(docId: string) {
  const { documentById } = await import("./reports");
  const doc = await documentById(docId);
  if (!doc) return [];
  const { documentPdf } = await import("./pdf");
  const { annexureXlsx, annexureName } = await import("./annexure");
  const { companyTax } = await import("./posting");
  const b64 = (x: Uint8Array | Buffer) => Buffer.from(x).toString("base64");
  const safe = doc.number.replace(/[\\/:*?"<>|]+/g, "-");
  return [
    { filename: `${safe}.pdf`, content: b64(await documentPdf(doc, await companyTax())) },
    { filename: `${annexureName(doc.number)}.xlsx`, content: b64(await annexureXlsx(doc)) },
  ];
}
