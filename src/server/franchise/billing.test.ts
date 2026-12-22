import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, isNotNull } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on PGlite: Vishwaship invoices the franchise, the franchise invoices its customer — never billed twice,
// Vishwaship's GST report counts only its own documents, and the franchise is paid its margin + GST.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ revokeAllSessions: async () => {} }));

const bill = await import("./billing");
const inv = await import("@/server/gst/invoicing");
const gstAdmin = await import("@/server/gst/admin");
const commission = await import("./commission");
const { issueAutoNote } = await import("@/server/billing");
const ADMIN = "u_admin";

async function ship(id: string, org: string, at: Date, eligible = 10_000, customerBps = 5000, status = "delivered") {
  const sell = eligible + Math.round((eligible * customerBps) / 10_000), gst = Math.round(sell * 0.18);
  await db.insert(schema.quotes).values({ id: `q_${id}`, orgId: org, provider: "x", carrierCode: "dl", serviceName: "Surface", mode: "B2C", request: {},
    priced: { eligibleCostPreTax: eligible, passThroughPreTax: 0, costPreTax: eligible, sellingSubtotal: sell, gst, gstBps: 1800, markup: { bps: customerBps }, lines: [{ code: "freight", label: "Freight", costPreTax: eligible, markupEligible: true, sellPreTax: sell }] }, totalPaise: sell + gst, expiresAt: at });
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: org, orderNumber: id, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, consignee: {} });
  await db.insert(schema.shipments).values({ id, orgId: org, orderId: `o_${id}`, providerAccountId: "pa", provider: "x", carrierCode: "dl", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${id}`,
    bookingStatus: "confirmed", status, quoteId: `q_${id}`, sellPaise: sell + gst, costPaise: eligible, chargeableWeightGrams: 500, deliveredAt: at, createdAt: at });
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.pricingSettings).values({ key: "company_billing", value: { legalName: "Vishwaship Technology Solutions", gstin: "07AAAAA0000A1Z5", address: "Delhi", stateCode: "07", email: "x@example.test", sac: "996812" } });
  await db.insert(schema.franchises).values({ id: "fr_n", code: "VSF-0001", businessName: "Nagpur Movers", ownerName: "Asha", mobile: "9876500000", email: "fr@example.test", status: "active",
    baseMarkupBps: 2000, commissionFrom: new Date("2026-01-01T00:00:00Z"), address: { line1: "1 Main Rd", city: "Nagpur", state: "Maharashtra", pincode: "440001" } });
  await db.insert(schema.orgs).values({ id: "org_c", name: "c", businessName: "Asha Sarees", franchiseId: "fr_n", franchiseLinkedAt: new Date("2026-01-01T00:00:00Z"), createdAt: new Date("2026-01-01T00:00:00Z"), gstin: "27BBBBB1111B1Z5", address: { state: "Maharashtra" } });
  await db.insert(schema.wallets).values({ id: "w_c", orgId: "org_c" });
  await ship("s_sep", "org_c", new Date("2026-09-20T06:00:00Z")); // before the switch: Vishwaship's
  await ship("s_oct", "org_c", new Date("2026-10-10T06:00:00Z")); // franchise-billed
  await ship("s_oct_rto", "org_c", new Date("2026-10-12T06:00:00Z"), 10_000, 5000, "rto_delivered");
});

describe("switching the model", () => {
  it("needs GSTIN, legal name and a unique non-VS prefix", async () => {
    await expect(bill.saveBillingSettings(ADMIN, "fr_n", { model: "franchise", legalName: "Nagpur Movers LLP", prefix: "NGP1" })).rejects.toThrow(/GSTIN/);
    await db.update(schema.franchises).set({ gstin: "27AAAPL1234C1Z5" }).where(eq(schema.franchises.id, "fr_n"));
    await expect(bill.saveBillingSettings(ADMIN, "fr_n", { model: "franchise", legalName: "Nagpur Movers LLP", prefix: "VSX" })).rejects.toThrow(/VS/);
    await expect(bill.saveBillingSettings(ADMIN, "fr_n", { model: "franchise", legalName: "Nagpur Movers LLP", prefix: "n" })).rejects.toThrow(/prefix/);
    await bill.saveBillingSettings(ADMIN, "fr_n", { model: "franchise", legalName: "Nagpur Movers LLP", prefix: "ngp1", from: "2026-10-01" });
    const [f] = await db.select().from(schema.franchises).where(eq(schema.franchises.id, "fr_n"));
    expect(f).toMatchObject({ billingModel: "franchise", invoicePrefix: "NGP1", legalName: "Nagpur Movers LLP" });
  });
});

describe("two-step invoicing", () => {
  it("Vishwaship's own invoice skips franchise-billed shipments; the franchise's takes only those", async () => {
    const vs = await inv.collectInvoiceLines("org_c", new Date("2026-09-01T00:00:00Z"), new Date("2026-10-31T23:59:59Z"), 1800);
    expect(vs.lines.map((l) => l.shipmentId)).toEqual(["s_sep"]);
    const fr = await inv.collectInvoiceLines("org_c", new Date("2026-09-01T00:00:00Z"), new Date("2026-10-31T23:59:59Z"), 1800, "franchise", "fr_n");
    expect(fr.lines.map((l) => l.shipmentId).sort()).toEqual(["s_oct", "s_oct_rto"]);
  });

  it("the franchise invoices its customer in its own series and GSTIN; never twice", async () => {
    expect(await bill.issueCustomerInvoices({ userId: "u_fr", kind: "franchise" }, "fr_n", "2026-10")).toBe(1);
    expect(await bill.issueCustomerInvoices({ userId: "u_fr", kind: "franchise" }, "fr_n", "2026-10")).toBe(0);
    const [d] = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.issuerFranchiseId, "fr_n"));
    expect(d).toMatchObject({ orgId: "org_c", number: "NGP1/2627/0001", supplierGstin: "27AAAPL1234C1Z5", supplierName: "Nagpur Movers LLP", recipientGstin: "27BBBBB1111B1Z5", taxablePaise: 30_000 });
    expect(d.cgstPaise! + d.sgstPaise!).toBe(d.gstPaise); // Maharashtra → Maharashtra: CGST + SGST
    await expect(bill.issueCustomerInvoices({ userId: "u_fr", kind: "franchise" }, "fr_n", "2099-01")).rejects.toThrow(/after the month ends/);
  });

  it("Vishwaship invoices the franchise its buy price (cost + base markup), inter-state IGST", async () => {
    expect(await bill.issueFranchisePurchaseInvoices(ADMIN, "2026-10")).toBe(1);
    expect(await bill.issueFranchisePurchaseInvoices(ADMIN, "2026-10")).toBe(0);
    const [d] = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.recipientFranchiseId, "fr_n"));
    expect(d.orgId).toBeNull();
    expect(d.number).toMatch(/^VS\/26-27\/\d{5}$/);
    expect(d).toMatchObject({ taxablePaise: 24_000, gstPaise: 4_320, recipientGstin: "27AAAPL1234C1Z5", igstPaise: 4_320 }); // 2 × (₹100 + 20%)
  });

  it("Vishwaship's GST report: its own invoices incl. the one to the franchise, never the franchise's to its customer", async () => {
    const o = await gstAdmin.outward(new Date("2026-01-01T00:00:00Z"), new Date("2027-12-31T00:00:00Z"));
    expect(o.docs.some((d) => d.number.startsWith("NGP1/"))).toBe(false);
    expect(o.docs.find((d) => d.recipientFranchiseId === "fr_n")?.customer).toMatch(/franchise/);
  });

  it("weight debit note on a franchise-billed shipment: franchise → customer and Vishwaship → franchise", async () => {
    await db.insert(schema.weightDisputes).values({ id: "wd1", orgId: "org_c", shipmentId: "s_oct", declaredGrams: 500, carrierGrams: 1500, revisedChargeableGrams: 1500, chargePaise: 5_900, deadlineAt: new Date(), status: "charged" });
    await issueAutoNote({ orgId: "org_c", kind: "debit_note", totalPaise: 5_900, reason: "Weight discrepancy", refType: "dispute", refId: "wd1" });
    await issueAutoNote({ orgId: "org_c", kind: "debit_note", totalPaise: 5_900, reason: "Weight discrepancy", refType: "dispute", refId: "wd1" }); // once
    const notes = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.kind, "debit_note"));
    expect(notes).toHaveLength(2);
    expect(notes.find((n) => n.issuerFranchiseId === "fr_n")?.number).toBe("NGP1D/2627/0001");
    expect(notes.find((n) => n.recipientFranchiseId === "fr_n")?.number).toMatch(/^VD\/\d{2}-\d{2}\/\d{5}$/);
  });
});

describe("franchise payout under its own invoicing", () => {
  it("margin + GST on franchise-billed shipments, RTO-delivered included; Vishwaship-billed ones keep the old commission", async () => {
    await commission.accrueCommissions("fr_n");
    const lines = await db.select().from(schema.franchiseCommissions).where(and(eq(schema.franchiseCommissions.franchiseId, "fr_n"), isNotNull(schema.franchiseCommissions.shipmentId)));
    const by = Object.fromEntries(lines.map((l) => [l.shipmentId, l.amountPaise]));
    expect(by.s_oct).toBe(3_000 + 540); // (₹150 − ₹120) + 18% GST
    expect(by.s_oct_rto).toBe(3_540);
    expect(by.s_sep).toBe(3_000); // before the switch: commission only (customer 50% − base 20% of ₹100)
  });
});

describe("statement deductions like Amazon / Meesho", () => {
  it("GST TCS 0.5% + TDS 194-O on the franchise's sales (5% without PAN); TDS 194H only on commission", async () => {
    expect(await commission.generatePayouts(ADMIN, "2026-10", new Date("2026-11-05T06:00:00Z"))).toBe(1);
    const [p] = await db.select().from(schema.franchisePayouts).where(eq(schema.franchisePayouts.franchiseId, "fr_n"));
    // lines: s_oct 3,540 + s_oct_rto 3,540 (franchise sales ₹150 each) and s_sep 3,000 commission
    expect(p).toMatchObject({ grossPaise: 10_080, supplyPaise: 30_000, tcsPaise: 150, tds194oPaise: 1_500, tdsPaise: 60 + 1_500 });
    expect(p.netPaise).toBe(10_080 - 1_560 - 150);
    await commission.cancelPayout(ADMIN, p.id, "Redo with PAN");
    await db.update(schema.franchises).set({ pan: "AAAPL1234C" }).where(eq(schema.franchises.id, "fr_n"));
    expect(await commission.generatePayouts(ADMIN, "2026-10", new Date("2026-11-05T06:00:00Z"))).toBe(1);
    const again = (await db.select().from(schema.franchisePayouts).where(eq(schema.franchisePayouts.franchiseId, "fr_n"))).find((x) => x.status === "draft")!;
    expect(again).toMatchObject({ tds194oPaise: 30, tcsPaise: 150, tdsPaise: 90, netPaise: 10_080 - 90 - 150 });
    await commission.adjustPayout(ADMIN, again.id, -10, "Branding kit");
    expect((await db.select().from(schema.franchisePayouts).where(eq(schema.franchisePayouts.id, again.id)))[0].netPaise).toBe(10_080 - 90 - 150 - 1_000);
  });
});
