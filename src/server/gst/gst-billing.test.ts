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
async function ship(orgId: string, status: string, sellPaise = 11800) {
  const id = `shp_${++n}`, orderId = `ord_${n}`, quoteId = `q_${n}`;
  const taxable = Math.round((sellPaise * 10_000) / 11_800);
  const priced = { lines: [{ code: "freight", label: "Freight", costPreTax: taxable, markupEligible: true, sellPreTax: taxable }], gstBps: 1800, gst: sellPaise - taxable, total: sellPaise };
  await db.insert(schema.quotes).values({ id: quoteId, orgId, provider: "demo", carrierCode: "dl", serviceName: "Surface", mode: "B2C", request: {}, priced, totalPaise: sellPaise, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: orderId, orgId, orderNumber: `ORD-${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 100000, consignee: {}, status: "booked" } as typeof schema.orders.$inferInsert);
  await db.insert(schema.shipments).values({ id, orgId, orderId, providerAccountId: "pa", provider: "demo", carrierCode: "dl", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${n}`, bookingStatus: "confirmed", status, quoteId, sellPaise, costPaise: 0, chargeableWeightGrams: 500 });
  return id;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.pricingSettings).values([{ key: "gst_bps", value: 1800 }, { key: "company_billing", value: companyFrom({ gstin: VS_GSTIN, stateCode: "07", address: "Plot 1, Okhla, New Delhi 110020", bankAccountNo: "001122334455", bankIfsc: "HDFC0001234", bankName: "HDFC Bank" }) }]);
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
    expect(companyFrom({ legalName: "", sac: "x" })).toMatchObject({ legalName: "Vishwaship Technology Solutions", sac: "996812", perShipmentInvoice: true });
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
    expect(d.number).toMatch(/^VS\/INV\/\d{4}-\d{2}\/\d{5}$/);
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
    const pdf = await documentPdf(doc!, await companyTax());
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1500);
  });

  it("is not offered when the admin switches per-shipment invoices off", async () => {
    await db.update(schema.pricingSettings).set({ value: companyFrom({ gstin: VS_GSTIN, perShipmentInvoice: false }) }).where(eq(schema.pricingSettings.key, "company_billing"));
    const id = await ship("org_s", "delivered");
    expect((await shipmentInvoiceState("org_s", id)).kind).toBe("wait");
  });
});
