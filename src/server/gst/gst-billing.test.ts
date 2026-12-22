import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { gstinChecksumOk, gstinProblem, panOfGstin } from "@/lib/gst";
import { companyFrom, formatAddress, numberInWords, rupeesInWords, termsList, DEFAULT_TERMS } from "@/lib/company";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { issueShipmentInvoice, shipmentInvoiceState } = await import("./shipment-invoice");
const { collectInvoiceLines } = await import("./invoicing");
const { documentById } = await import("./reports");
const { documentPdf } = await import("./pdf");
const { companyTax } = await import("./posting");

/** A GSTIN with a correct check digit for the given first 14 characters. */
function withCheck(first14: string) {
  const A = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const c of A) if (gstinChecksumOk(first14 + c)) return first14 + c;
  throw new Error("no check digit");
}
const VS_GSTIN = withCheck("07AAKCV1234Q1Z"), CUST_GSTIN = withCheck("07AABCS5678R1Z"), OTHER_GSTIN = withCheck("27AABCM9999K1Z");

let n = 0;
async function ship(orgId: string, status: string, sellPaise = 11800, createdAt = new Date()) {
  const id = `shp_${++n}`, orderId = `ord_${n}`, quoteId = `q_${n}`;
  const taxable = Math.round((sellPaise * 10_000) / 11_800);
  const priced = { lines: [{ code: "freight", label: "Freight", costPreTax: taxable, markupEligible: true, sellPreTax: taxable }], gstBps: 1800, gst: sellPaise - taxable, total: sellPaise };
  await db.insert(schema.quotes).values({ id: quoteId, orgId, provider: "demo", carrierCode: "dl", serviceName: "Surface", mode: "B2C", request: {}, priced, totalPaise: sellPaise, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: orderId, orgId, orderNumber: `ORD-${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 100000, consignee: {}, status: "booked" } as typeof schema.orders.$inferInsert);
  await db.insert(schema.shipments).values({ id, orgId, orderId, providerAccountId: "pa", provider: "demo", carrierCode: "dl", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${n}`, bookingStatus: "confirmed", status, quoteId, sellPaise, costPaise: 0, chargeableWeightGrams: 500, createdAt });
  return id;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.pricingSettings).values([{ key: "gst_bps", value: 1800 }, { key: "company_billing", value: companyFrom({ gstin: VS_GSTIN, stateCode: "07", address: "Plot 1, Okhla, New Delhi 110020", bankAccountNo: "001122334455", bankIfsc: "HDFC0001234", bankName: "HDFC Bank", perShipmentInvoice: true }) }]);
  await db.insert(schema.orgs).values([
    { id: "org_s", name: "s", businessName: "Sharma Store", gstLegalName: "Sharma Enterprises Pvt Ltd", gstin: CUST_GSTIN, address: { line1: "12 Main Road", city: "New Delhi", state: "Delhi", pincode: "110001" } },
    { id: "org_m", name: "m", businessName: "Mumbai Mart", gstin: OTHER_GSTIN, address: { line1: "5 Link Road", city: "Mumbai", state: "Maharashtra", pincode: "400001" } },
  ]);
});

describe("GST helpers", () => {
  it("validates the GSTIN check digit", () => {
    expect(gstinChecksumOk("27AAPFU0939F1ZV")).toBe(true);
    expect(gstinChecksumOk("27AAPFU0939F1ZW")).toBe(false);
    expect(gstinProblem("")).toBe("");
    expect(gstinProblem("27AAPFU0939F1ZW")).toMatch(/check digit/);
    expect(gstinProblem("99AAPFU0939F1ZV")).toMatch(/not a GST state code/);
    expect(gstinProblem("abc")).toMatch(/15 characters/);
    expect(panOfGstin("27AAPFU0939F1ZV")).toBe("AAPFU0939F");
  });
  it("writes amounts in Indian words", () => {
    expect(numberInWords(0)).toBe("Zero");
    expect(numberInWords(118)).toBe("One Hundred Eighteen");
    expect(numberInWords(1_23_45_678)).toBe("One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight");
    expect(rupeesInWords(11850)).toBe("Indian Rupees One Hundred Eighteen and Fifty Paise Only");
    expect(rupeesInWords(100000)).toBe("Indian Rupees One Thousand Only");
  });
  it("formats addresses and terms", () => {
    expect(formatAddress({ line1: "12 Main Road", line2: "", city: "New Delhi", state: "Delhi", pincode: "110001" })).toBe("12 Main Road, New Delhi, Delhi - 110001");
    expect(termsList("1. Pay now\n\n2) Keep it")).toEqual(["Pay now", "Keep it"]);
    expect(termsList(DEFAULT_TERMS).length).toBeGreaterThan(4);
    expect(companyFrom({ legalName: "", sac: "x" })).toMatchObject({ legalName: "Monty Panchal", tradeName: "Vishwaship Technology Solutions", sac: "996812", perShipmentInvoice: false, autoMonthlyInvoice: true, gstin: "05CZSPP7978K3Z3", stateCode: "05" });
    expect(gstinChecksumOk("05CZSPP7978K3Z3")).toBe(true);
  });
});

describe("per-shipment GST tax invoice", () => {
  it("waits until the courier has picked the shipment up", async () => {
    const id = await ship("org_s", "booked");
    expect((await shipmentInvoiceState("org_s", id)).kind).toBe("wait");
    expect((await issueShipmentInvoice("org_s", id, null)).ok).toBe(false);
  });

  it("is not issued for a cancelled shipment or another customer's shipment", async () => {
    const id = await ship("org_s", "cancelled");
    expect((await shipmentInvoiceState("org_s", id)).kind).toBe("none");
    const other = await ship("org_m", "in_transit");
    expect((await shipmentInvoiceState("org_s", other)).kind).toBe("none");
  });

  it("issues once from Vishwaship's GSTIN to the customer's legal name, address and GSTIN (same state: CGST + SGST)", async () => {
    const id = await ship("org_s", "in_transit", 11800);
    const a = await issueShipmentInvoice("org_s", id, "usr_1");
    expect(a).toMatchObject({ ok: true, created: true });
    const b = await issueShipmentInvoice("org_s", id, "usr_1");
    expect(b).toMatchObject({ ok: true, created: false });
    if (!a.ok || !b.ok) throw new Error("not issued");
    expect(b.docId).toBe(a.docId);
    const docs = await db.select().from(schema.billingDocuments).where(and(eq(schema.billingDocuments.refType, "shipment"), eq(schema.billingDocuments.refId, id)));
    expect(docs).toHaveLength(1);
    const d = docs[0];
    expect(d).toMatchObject({ supplierGstin: VS_GSTIN, recipientGstin: CUST_GSTIN, recipientName: "Sharma Enterprises Pvt Ltd", recipientState: "07", placeOfSupply: "07", totalPaise: 11800, taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, igstPaise: 0, periodFrom: null });
    expect(d.recipientAddress).toBe("12 Main Road, New Delhi, Delhi - 110001");
    expect(d.number).toMatch(/^VS\/\d{2}-\d{2}\/\d{5}$/);
    expect((await shipmentInvoiceState("org_s", id)).kind).toBe("issued");
  });

  it("is left out of the period invoice afterwards (never billed twice)", async () => {
    const billed = await ship("org_s", "delivered", 23600);
    const r = await issueShipmentInvoice("org_s", billed, null);
    expect(r.ok).toBe(true);
    const later = await ship("org_s", "delivered", 5900);
    const { lines } = await collectInvoiceLines("org_s", new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000), 1800);
    const ids = lines.map((l) => l.shipmentId);
    expect(ids).toContain(later);
    expect(ids).not.toContain(billed);
  });

  it("charges IGST to a customer in another state, and the PDF renders", async () => {
    const id = await ship("org_m", "picked_up", 11800);
    const r = await issueShipmentInvoice("org_m", id, null);
    if (!r.ok) throw new Error(r.message);
    const doc = await documentById(r.docId, "org_m");
    expect(doc?.tax).toMatchObject({ igstPaise: 1800, cgstPaise: 0, placeOfSupply: "27", recipientName: "Mumbai Mart", recipientState: "27" });
    expect(await documentById(r.docId, "org_s")).toBeNull(); // another customer cannot open it
    // owner 2026-12-22: the Merchant ID is under "Bill to", on screen and in the PDF
    const [mo] = await db.select({ m: schema.orgs.merchantId }).from(schema.orgs).where(eq(schema.orgs.id, "org_m"));
    expect(doc!.merchantId).toBe(mo.m);
    vi.stubGlobal("React", await import("react"));
    const { TaxInvoice } = await import("@/components/billing/TaxInvoice"), { renderToStaticMarkup } = await import("react-dom/server");
    expect(renderToStaticMarkup(TaxInvoice({ doc: doc!, company: await companyTax() }))).toContain(`Merchant ID:</b> <span class="mono">${mo.m}</span>`);
    const pdf = await documentPdf(doc!, await companyTax());
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1500);
  });

  it("is not offered when the admin switches per-shipment invoices off", async () => {
    await db.update(schema.pricingSettings).set({ value: companyFrom({ gstin: VS_GSTIN, perShipmentInvoice: false }) }).where(eq(schema.pricingSettings.key, "company_billing"));
    const id = await ship("org_s", "delivered");
    expect((await shipmentInvoiceState("org_s", id)).kind).toBe("wait");
    await db.update(schema.pricingSettings).set({ value: companyFrom({ gstin: VS_GSTIN, stateCode: "07" }) }).where(eq(schema.pricingSettings.key, "company_billing"));
  });
});

const { previousMonth, runMonthlyInvoices, monthlyInvoiceFor, invoiceEmailVars } = await import("./monthly");
describe("monthly tax invoice (1st of the month)", () => {
  const IST = (s: string) => new Date(`${s}+05:30`);

  it("bills the calendar month before, in India time", () => {
    const p = previousMonth(IST("2027-01-01T00:30:00"));
    expect(p.key).toBe("2026-12");
    expect(p.from.toISOString()).toBe(IST("2026-12-01T00:00:00").toISOString());
    expect(p.to.toISOString()).toBe(IST("2026-12-31T23:59:59.999").toISOString());
    expect(previousMonth(IST("2027-03-01T09:00:00")).to.toISOString()).toBe(IST("2027-02-28T23:59:59.999").toISOString());
    expect(previousMonth(IST("2026-12-31T23:59:00")).key).toBe("2026-11");
  });

  it("issues one invoice per seller: all AWBs + notifications + store, exact GST, dated the last day, never twice", async () => {
    await db.insert(schema.orgs).values({ id: "org_mo", name: "mo", businessName: "Monthly Mart", gstin: CUST_GSTIN, address: { line1: "1 Ring Road", city: "Delhi", state: "Delhi", pincode: "110001" } });
    const a1 = await ship("org_mo", "delivered", 11800, IST("2026-12-01T00:05:00"));
    const a2 = await ship("org_mo", "in_transit", 5900, IST("2026-12-31T23:50:00"));
    await ship("org_mo", "delivered", 23600, IST("2027-01-01T00:10:00")); // next month: not on this invoice
    await ship("org_mo", "cancelled", 11800, IST("2026-12-10T10:00:00")).then((id) => db.update(schema.shipments).set({ bookingStatus: "cancelled" }).where(eq(schema.shipments.id, id)));
    const [w] = await db.insert(schema.wallets).values({ id: "wal_mo", orgId: "org_mo" }).returning();
    let k = 0;
    for (const [kind, amt, memo] of [["credits_purchase", -59000, "WhatsApp credits x1000"], ["store_plan", -35400, "Online Store plan (Dec)"]] as const)
      await db.insert(schema.ledgerEntries).values({ id: `le_mo${++k}`, walletId: w.id, kind, amountPaise: amt, idempotencyKey: `mo${k}`, balanceAfterPaise: 0, reservedAfterPaise: 0, memo, createdAt: IST("2026-12-15T12:00:00") });

    // nothing is issued by itself before the CA's decisions are recorded and the owner switches it on
    expect(await runMonthlyInvoices(IST("2027-01-01T00:13:00"))).toMatchObject({ skipped: expect.stringMatching(/CA approval/) });
    const { recordApproval, setLive } = await import("@/server/fin/approvals");
    for (const [topic, choice] of [["tax_classification"], ["wallet_advance", "advance"], ["eco", "not_applicable"], ["historical_migration"]] as const) await recordApproval({ userId: "ca", role: "ca" }, { topic, choice, decision: "approved", caName: "CA Test", reference: "Letter" });
    await setLive("owner", true);
    const q = await runMonthlyInvoices(IST("2027-01-01T00:13:00"));
    expect(q).toMatchObject({ month: "2026-12" });
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, "billing.monthly_org:2026-12:org_mo"));
    expect(jobs).toHaveLength(1);
    expect(await runMonthlyInvoices(IST("2027-01-01T01:13:00"))).toMatchObject({ skipped: "Already queued" });

    const r = await monthlyInvoiceFor("org_mo", "2026-12");
    if (!r.ok) throw new Error(String(r.reason));
    const doc = (await documentById(r.id, "org_mo"))!;
    expect(doc.periodFrom?.toISOString()).toBe(IST("2026-12-01T00:00:00").toISOString());
    expect(doc.docDate.toISOString()).toBe(IST("2026-12-31T23:59:59.999").toISOString());
    expect(doc.taxPeriod).toBe("2026-12");
    // 11800 + 5900 shipping, 59000 + 35400 services, all tax-inclusive at 18%: GST is exactly what was charged
    expect(doc.totalPaise).toBe(11800 + 5900 + 59000 + 35400);
    expect(doc.taxablePaise).toBe(10000 + 5000 + 50000 + 30000);
    expect(doc.gstPaise).toBe(1800 + 900 + 9000 + 5400);
    expect((doc.cgstPaise ?? 0) + (doc.sgstPaise ?? 0)).toBe(doc.gstPaise);
    const { sections, splitLines } = await import("./sections");
    const secs = sections(splitLines(doc.lines as never[], { supplierState: "07", pos: "07", rateBps: 1800 }));
    expect(secs.map((x) => [x.service, x.awbs || x.items, x.taxablePaise + x.gstPaise])).toEqual([["shipping", 2, 17700], ["notifications", 1, 59000], ["subscription", 1, 35400]]);
    const ids = (doc.lines as Array<{ shipmentId?: string }>).map((l) => l.shipmentId).filter(Boolean);
    expect(new Set(ids)).toEqual(new Set([a1, a2]));

    expect(await monthlyInvoiceFor("org_mo", "2026-12")).toMatchObject({ ok: false, reason: "overlap" });
    const alerts = await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, "org_mo"));
    expect(alerts.some((x) => x.title.includes(r.number))).toBe(true);
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `billing.invoice_email:${r.id}`)))).toHaveLength(1);
    const v = await invoiceEmailVars(r.id);
    expect(v).toMatchObject({ invoice_number: r.number, awb_count: "2", customer_name: "Monthly Mart" });
    expect(v.services).toContain("Courier & shipping services (2 AWBs)");

    // AWB annexure: one row per AWB, totals equal the invoice
    const { annexureXlsx, annexureZip } = await import("./annexure");
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await annexureXlsx(doc) as never);
    expect(wb.worksheets.map((x) => x.name)).toEqual(["Summary", "For your CA (GST)", "AWB Charges", "Other Services", "All Charge Lines"]);
    const awb = wb.getWorksheet("AWB Charges")!;
    expect(awb.rowCount).toBe(1 + 2 + 1); // header, 2 AWBs, total
    const tot = awb.getRow(4).values as unknown[];
    expect(tot[tot.length - 1]).toBe(177);
    const summary = wb.getWorksheet("Summary")!;
    let check = "";
    summary.eachRow((row) => { if (row.getCell(1).value === "Check") check = String(row.getCell(2).value); });
    expect(check).toMatch(/add up exactly/);
    const z = await annexureZip(doc);
    expect(z.data.subarray(0, 2).toString()).toBe("PK");
    expect(z.name).toMatch(/_AWB_details\.zip$/);
    const ca = wb.getWorksheet("For your CA (GST)")!.getRow(2).values as unknown[];
    expect(ca.slice(1, 4)).toEqual([VS_GSTIN, expect.any(String), r.number]);
    expect(ca[10]).toBe(950); // taxable at 18%

    // GSTR workbook for Vishwaship's CA: every figure equals the documents
    const { gstrWorkbook } = await import("./gstr");
    const g = await gstrWorkbook([{ ...doc, customer: "Monthly Mart" }] as never, { period: "Dec 2026", gstin: VS_GSTIN, name: "Vishwaship", supplierState: "07" });
    expect(g.ok).toBe(true);
    expect(g.net.taxable).toBe(doc.taxablePaise);
    const gw = new ExcelJS.Workbook(); await gw.xlsx.load(g.buffer as never);
    expect(gw.getWorksheet("b2b")!.rowCount).toBe(2);
    expect((gw.getWorksheet("b2b")!.getRow(2).values as unknown[])[3]).toBe(r.number);
  });

  it("does not start before December 2026 or when switched off", async () => {
    expect(await runMonthlyInvoices(IST("2026-12-01T10:00:00"))).toMatchObject({ queued: 0 });
    await db.update(schema.pricingSettings).set({ value: companyFrom({ autoMonthlyInvoice: false }) }).where(eq(schema.pricingSettings.key, "company_billing"));
    expect(await runMonthlyInvoices(IST("2027-02-01T10:00:00"))).toMatchObject({ skipped: "Monthly invoices are switched off" });
  });
});
