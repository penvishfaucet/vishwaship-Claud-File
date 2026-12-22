import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, sql } from "drizzle-orm";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as schema from "@/server/db/schema";
import { companyFrom } from "@/lib/company";
import { gstinChecksumOk } from "@/lib/gst";
import { advanceMonth, fyOf, periodOf, periodRange, seriesNumber } from "@/lib/fin";

const client = new PGlite();
const db = drizzle(client, { schema });
const files = new Map<string, Buffer>();
let who: { userId: string; orgId: string } | null = null;
let staff: { userId: string; role: string } | null = null;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/storage", async (orig) => ({ ...(await orig<object>()), putPrivate: async (k: string, b: Buffer) => { files.set(k, Buffer.from(b)); }, getPrivate: async (k: string) => files.get(k)! }));
vi.mock("@/server/auth/session", async () => { const { can } = await import("@/server/auth/rbac"); return { apiCustomer: async () => who, apiStaff: async (p: never) => (staff && can(staff.role as never, p) ? staff : null) }; });

const { nextNumber } = await import("./sequence");
const { taxOn, serviceConfigs, configOn } = await import("./tax");
const { recordApproval, setLive, liveState } = await import("./approvals");
const inv = await import("./invoices");
const led = await import("./ledger");
const imp = await import("./imports");
const ret = await import("./returns");
const per = await import("./periods");
const dash = await import("./dashboard");
const exp = await import("./exports");
const reg = await import("./registrations");
const fees = await import("./store-fees");
const { feeBpsFor, sweepStoreFees } = await import("@/server/store/fee");
const { generatePeriodInvoice } = await import("@/server/gst/invoicing");
const { postNote } = await import("@/server/gst/notes");
const { documentById, documents } = await import("@/server/gst/reports");
const { outward } = await import("@/server/gst/admin");

const IST = (s: string) => new Date(`${s}+05:30`);
const good = (f: string) => { for (const c of "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") if (gstinChecksumOk(f + c)) return f + c; throw new Error("x"); };
const VS = good("05AAKCV1234Q1Z"), UK = good("05AABCS5678R1Z"), MH = good("27AABCM9999K1Z"), SUP = good("07AAACD1111E1Z");
const from = IST("2026-10-01T00:00:00"), to = IST("2026-10-31T23:59:59.999");
const CA = { userId: "u_ca", role: "ca" };
let n = 0;
async function ship(orgId: string, sellPaise: number, at: Date, o: { cod?: number; status?: string } = {}) {
  const id = `s${++n}`, taxable = Math.round((sellPaise * 10_000) / 11_800);
  await db.insert(schema.quotes).values({ id: `q${n}`, orgId, provider: "demo", carrierCode: "dl", serviceName: "Surface", mode: "B2C", request: {}, priced: { lines: [{ code: "freight", label: "Freight", costPreTax: 1, markupEligible: true, sellPreTax: taxable }], gstBps: 1800, gst: sellPaise - taxable, total: sellPaise }, totalPaise: sellPaise, expiresAt: at });
  await db.insert(schema.orders).values({ id: `o${n}`, orgId, orderNumber: `ORD-${n}`, mode: "B2C", paymentType: o.cod ? "cod" : "prepaid", codAmountPaise: o.cod ?? 0, declaredValuePaise: 100000, consignee: { name: "Buyer" }, status: "booked" } as typeof schema.orders.$inferInsert);
  await db.insert(schema.shipments).values({ id, orgId, orderId: `o${n}`, providerAccountId: "pa", provider: "demo", carrierCode: "dl", carrierName: "Delhivery", serviceName: "Surface", awb: `AWB${1000 + n}`, bookingStatus: "confirmed", status: o.status ?? "delivered", deliveredAt: at, quoteId: `q${n}`, sellPaise, costPaise: 4321, chargeableWeightGrams: 500, createdAt: at });
  return id;
}
let e = 0;
const entry = (orgId: string, kind: string, amountPaise: number, at: Date, x: Partial<typeof schema.ledgerEntries.$inferInsert> = {}) => db.insert(schema.ledgerEntries).values({ id: `le${++e}`, walletId: `w_${orgId}`, kind, amountPaise, idempotencyKey: `k${e}`, balanceAfterPaise: 0, reservedAfterPaise: 0, memo: kind, createdAt: at, ...x } as typeof schema.ledgerEntries.$inferInsert);
const sale = async () => (await outward(IST("2026-04-01T00:00:00"), IST("2027-03-31T23:59:59"))).totals;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.pricingSettings).values([{ key: "gst_bps", value: 1800 }, { key: "store_fee_bps", value: 250 }, { key: "free_trial", value: { enabled: false, days: 30, startsOn: "2026-11-26" } }, { key: "company_billing", value: companyFrom({ gstin: VS, stateCode: "05", address: "Haridwar" }) }]);
  const org = (id: string, gstin: string | null, state: string) => ({ id, name: id, businessName: `Shop ${id}`, gstin, address: { line1: "1 Road", city: "City", state, pincode: "249401" } });
  await db.insert(schema.orgs).values([org("uk", UK, "Uttarakhand"), org("mh", MH, "Maharashtra"), org("un", null, "Maharashtra"), org("st", null, "Uttarakhand")]);
  await db.insert(schema.wallets).values(["uk", "mh", "un", "st"].map((o) => ({ id: `w_${o}`, orgId: o })));
});

describe("numbers, dates and tax", () => {
  it("₹1,000 + 18% = ₹180 GST, ₹1,180", () => expect(taxOn({ taxability: "taxable", mechanism: "forward", rateBps: 1800, priceBasis: "exclusive" }, 100_000)).toMatchObject({ taxablePaise: 100_000, gstPaise: 18_000 }));
  it("no GST is charged on exempt services or under reverse charge", () => { expect(taxOn({ taxability: "exempt", mechanism: "forward", rateBps: 1800, priceBasis: "exclusive" }, 100).gstPaise).toBe(0); expect(taxOn({ taxability: "taxable", mechanism: "reverse", rateBps: 1800, priceBasis: "exclusive" }, 100).gstPaise).toBe(0); });
  it("April–March year in India time, numbers of at most 16 characters", () => { expect(fyOf(IST("2027-03-31T23:59:00"))).toBe(2026); expect(fyOf(IST("2027-04-01T00:01:00"))).toBe(2027); expect(seriesNumber("VS/26-27/", 1)).toBe("VS/26-27/00001"); });
  it("gives different, unbroken numbers to simultaneous requests", async () => { const got = await Promise.all(Array.from({ length: 12 }, () => db.transaction((tx) => nextNumber(tx as never, "receipt_voucher", IST("2031-05-01T10:00:00"))))); expect(new Set(got).size).toBe(12); expect(per.numberGaps(got)).toMatchObject({ missing: [], repeated: [] }); });
  it("an unapproved rate is never used; an approved one only from its date", async () => {
    const T = schema.gstServiceConfigs;
    await db.insert(T).values({ id: "new", service: "other", name: "Other", category: "other", sac: "998599", rateBps: 500, effectiveFrom: "2027-02-01" });
    expect(configOn(await serviceConfigs(), "other", IST("2027-03-01T00:00:00")).rateBps).toBe(1800);
    await db.update(T).set({ caStatus: "approved" }).where(eq(T.id, "new"));
    expect(configOn(await serviceConfigs(), "other", IST("2027-03-01T00:00:00")).rateBps).toBe(500);
    expect(configOn(await serviceConfigs(), "other", IST("2027-01-31T23:00:00")).rateBps).toBe(1800);
  });
  it("advance: only money still unused at the month end; later invoices use it up", () => { expect(advanceMonth(0, 100_000, 40_000)).toEqual({ table11A: 60_000, table11B: 0, closingPaise: 60_000 }); expect(advanceMonth(60_000, 0, 25_000)).toEqual({ table11A: 0, table11B: 25_000, closingPaise: 35_000 }); });
});

describe("CA approvals gate", () => {
  it("live billing cannot start before all four decisions", async () => {
    await expect(setLive("owner", true)).rejects.toThrow(/CA approval is missing/);
    await expect(recordApproval(CA, { topic: "wallet_advance", decision: "approved", caName: "CA Test", reference: "Letter 1" })).rejects.toThrow(/Choose/);
    for (const [topic, choice] of [["tax_classification"], ["wallet_advance", "advance"], ["eco", "not_applicable"], ["historical_migration"]] as const) await recordApproval(CA, { topic, choice, decision: "approved", caName: "CA Test", reference: "Letter 1" });
    await setLive("owner", true);
    expect(await liveState()).toMatchObject({ ready: true, on: true, missing: [] });
  });
  it("decisions cannot be edited or deleted", async () => { await expect(db.execute(sql`update ca_approvals set decision = 'rejected'`)).rejects.toThrow(); await expect(db.execute(sql`delete from ca_approvals`)).rejects.toThrow(); });
});

describe("invoices", () => {
  it("same State: CGST + SGST; other State: IGST; unregistered customer gets no invented GSTIN", async () => {
    for (const o of ["uk", "mh", "un"]) await ship(o, 118_000, IST("2026-10-10T12:00:00"));
    const [a, b, c] = [await generatePeriodInvoice("uk", from, to, { actor: null, docDate: to }), await generatePeriodInvoice("mh", from, to, { actor: null, docDate: to }), await generatePeriodInvoice("un", from, to, { actor: null, docDate: to })];
    if (!a.ok || !b.ok || !c.ok) throw new Error("not issued");
    expect(a.number).toMatch(/^VS\/26-27\/\d{5}$/);
    expect((await documentById(a.id))!).toMatchObject({ taxablePaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: 0, totalPaise: 118_000 });
    expect((await documentById(b.id))!).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18_000 });
    expect((await documentById(c.id))!).toMatchObject({ recipientGstin: null, gstPaise: 18_000 });
  });
  it("an issued invoice cannot be changed or deleted; a second run issues nothing", async () => {
    await expect(db.execute(sql`update billing_documents set total_paise = 1`)).rejects.toThrow();
    await expect(db.execute(sql`delete from billing_documents`)).rejects.toThrow();
    expect(await generatePeriodInvoice("uk", from, to, { actor: null, docDate: to })).toMatchObject({ ok: false });
  });
  it("draft: preview, approve, and issue only when nothing changed since", async () => {
    const f = IST("2026-11-01T00:00:00"), t = IST("2026-11-30T23:59:59.999");
    await ship("uk", 11_800, IST("2026-11-05T12:00:00"));
    const id = await inv.createDraft("u1", "uk", f, t);
    expect(Buffer.from(await inv.draftPdf(id)).subarray(0, 5).toString()).toBe("%PDF-");
    await expect(inv.moveDraft("u1", id, "issue")).rejects.toThrow(/Approve/);
    await inv.moveDraft("u1", id, "approve");
    await ship("uk", 5_900, IST("2026-11-06T12:00:00"));
    await expect(inv.moveDraft("u1", id, "issue")).rejects.toThrow(/changed/);
    await inv.moveDraft("u1", id, "approve");
    expect(await inv.moveDraft("u1", id, "issue")).toMatch(/VS\/26-27/);
  });
  it("credit note follows the original invoice and reduces sales", async () => {
    const before = await sale(), [o] = await db.select().from(schema.billingDocuments).where(and(eq(schema.billingDocuments.orgId, "mh"), eq(schema.billingDocuments.kind, "invoice")));
    const c = await postNote({ orgId: "mh", kind: "credit_note", totalPaise: 11_800, reason: "Refund", refType: "invoice", refId: o.number });
    expect(c.number).toMatch(/^VC\/26-27\//);
    expect((await sale()).taxablePaise).toBe(before.taxablePaise - 10_000);
    expect((await documentById(c.id))!).toMatchObject({ igstPaise: 1_800, originalDocId: o.id });
  });
  it("an outside invoice keeps its own PDF, is counted once and is hidden until published", async () => {
    const p = await PDFDocument.create(); const pg = p.addPage(); pg.drawText("ORIGINAL 77", { font: await p.embedFont(StandardFonts.Helvetica) });
    const pdf = Buffer.from(await p.save()), a = { orgId: "uk", kind: "invoice" as const, number: "OLD/77", docDate: "2026-05-31", from: "2026-05-01", to: "2026-05-31", taxablePaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: 0 };
    const x = await inv.addExternal("u1", a, pdf);
    await expect(inv.addExternal("u1", { ...a, number: "old/77" }, pdf)).rejects.toThrow(/Already/);
    await expect(inv.addExternal("u1", { ...a, number: "OLD/78", from: "2026-05-10" }, Buffer.concat([pdf, Buffer.from(" ")]))).rejects.toThrow(/covers/);
    const y = IST("2026-05-01T00:00:00"), z = IST("2026-05-31T23:59:59");
    expect(await documents("uk", y, z)).toHaveLength(0); expect(await documentById(x.id, "uk")).toBeNull();
    await inv.publishExternal("u1", x.id);
    expect(await documents("uk", y, z)).toHaveLength(1);
    const out = await (await import("@/server/gst/pdf")).documentPdf((await documentById(x.id, "uk"))!, companyFrom({}));
    expect(Buffer.from(out).equals(pdf)).toBe(true);
  });
  it("a month does not call the numbers of earlier months missing, but shows a real gap", async () => {
    const { numberGaps, yearNumbers } = per;
    const f = "2032-05-10T10:00:00", row = (i: number, at: string) => ({ id: `gap${i}`, orgId: "un", kind: "invoice", number: `VS/32-33/${String(i).padStart(5, "0")}`, docDate: IST(at), taxablePaise: 100, gstPaise: 18, totalPaise: 118, lines: [], source: "system" }) as unknown as typeof schema.billingDocuments.$inferInsert;
    await db.insert(schema.billingDocuments).values([row(1, "2032-04-10T10:00:00"), row(2, f), row(4, "2032-06-10T10:00:00")]);
    const gap = async (p: string) => (await inv.historyPreview(p)).issues.find((x) => x.what.startsWith("Repeated"))?.detail;
    expect(await gap("2032-05")).toBeUndefined();
    expect(await gap("2032-06")).toBe("VS/32-33/00003");
    expect(await gap("2032-07")).toBeUndefined();
    expect(numberGaps(await yearNumbers(IST("2032-06-30T23:59:59"))).missing).toEqual(["VS/32-33/00003"]);
  });
  it("no made-up IRN", async () => { const [o] = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.orgId, "mh")); await expect(inv.recordIrn("u1", o.id, { irn: "123", ackNo: "1", ackAt: "2026-10-31", qr: "x" })).rejects.toThrow(/64/); });
});

describe("Online Store fee", () => {
  const order = (id: string, o: Partial<typeof schema.storeOrders.$inferInsert> = {}) => db.insert(schema.storeOrders).values({ id, checkoutKey: `ck_${id}`, buyerToken: `bt_${id}`, storeId: "store1", orgId: "st", number: id, status: "placed", shippingOrderId: `o${n}`, paymentMethod: "razorpay", paymentStatus: "paid", totalPaise: 1_000_000, subtotalPaise: 1_000_000, buyer: {}, lines: [], createdAt: IST("2026-12-05T10:00:00"), ...o } as unknown as typeof schema.storeOrders.$inferInsert);
  it("rate: customer rule, then plan rule, then standard, by order date", () => {
    const rule = (scope: string, scopeId: string, feeBps: number, at: string) => ({ id: scope + at, scope, scopeId, feeBps, effectiveFrom: IST(at), note: null, createdBy: null, createdAt: IST(at) });
    const r = { feeBps: 150, rules: [rule("plan", "p1", 200, "2026-01-01T00:00:00"), rule("org", "a", 250, "2026-06-01T00:00:00")], planOf: new Map([["a", "p1"]]) };
    expect([feeBpsFor(r, "a", IST("2026-07-01T00:00:00")).bps, feeBpsFor(r, "a", IST("2026-05-01T00:00:00")).bps, feeBpsFor(r, "b", IST("2026-07-01T00:00:00")).bps]).toEqual([250, 200, 150]);
  });
  it("₹10,000 at 2.5% = ₹250 + ₹45 GST, once, only when delivered; the return gives it back with a credit note", async () => {
    await db.insert(schema.stores).values({ id: "store1", orgId: "st", slug: "st", name: "St", createdAt: IST("2025-01-01T00:00:00") } as typeof schema.stores.$inferInsert);
    for (const [id, st, o] of [["SO1", "delivered", {}], ["SO2", "delivered", { status: "cancelled" }], ["SO3", "rto_delivered", {}]] as const) { await ship("st", 11_800, IST("2026-12-06T10:00:00"), { status: st }); await order(id, o); }
    await sweepStoreFees(); await sweepStoreFees();
    const O = schema.storeOrders, by = async (id: string) => (await db.select().from(O).where(eq(O.id, id)))[0];
    const one = await by("SO1");
    expect(one).toMatchObject({ feePaise: 29_500, feeGstPaise: 4_500, feeBps: 250, feeBasePaise: 1_000_000 });
    expect(await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.idempotencyKey, "storefee:SO1"))).toHaveLength(1);
    expect(await fees.returnStoreFee("u1", "SO1", 500_000, "Half returned")).toMatchObject({ backPaise: 14_750 });
    await fees.returnStoreFee("u1", "SO1", 1_000_000, "Rest");
    await expect(fees.returnStoreFee("u1", "SO1", 100, "Again")).rejects.toThrow(/already/);
    expect((await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, "st")))[0].postedPaise).toBe(0);
    expect((await by("SO2")).feePaise ?? 0).toBe(0); expect((await by("SO3")).feePaise ?? 0).toBe(0);
  });
});

describe("books, COD and bank", () => {
  it("₹10,000 COD in and out: no invoice, no sales, a liability that ends at zero", async () => {
    const s = await ship("uk", 0, IST("2026-12-01T12:00:00"), { cod: 1_000_000 }), before = await sale();
    await db.insert(schema.codReceipts).values({ id: "cr1", awb: `AWB${1000 + n}`, amountPaise: 1_000_000, utr: "UTRCOD000001", remittedOn: IST("2026-12-08T12:00:00"), status: "matched", shipmentId: s, orgId: "uk", uploadedBy: "u1", createdAt: IST("2026-12-08T12:00:00") } as unknown as typeof schema.codReceipts.$inferInsert);
    await led.syncLedger();
    const cod = async () => 0 - ((await led.balances(IST("2027-03-31T00:00:00"))).find((x) => x.account === "2300")?.balancePaise ?? 0);
    expect(await cod()).toBe(1_000_000);
    await db.insert(schema.codRemittances).values({ id: "rem1", cycleDate: IST("2026-12-10T00:00:00"), expectedPayoutAt: IST("2026-12-10T00:00:00"), orgId: "uk", status: "paid", grossPaise: 1_000_000, deductionsPaise: 0, netPaise: 1_000_000, walletOffsetPaise: 0, reference: "UTRPAY000001", paidAt: IST("2026-12-10T12:00:00"), createdAt: IST("2026-12-10T12:00:00") } as unknown as typeof schema.codRemittances.$inferInsert);
    await db.insert(schema.codRemittanceItems).values({ id: "ri1", remittanceId: "rem1", shipmentId: s, orgId: "uk", codPaise: 1_000_000 } as unknown as typeof schema.codRemittanceItems.$inferInsert);
    await led.syncLedger();
    expect(await cod()).toBe(0);
    expect(await sale()).toEqual(before);
    const c = (await dash.codControl(IST("2026-12-01T00:00:00"), IST("2026-12-31T23:59:59"))).control.find((x) => x.party === "org:uk")!;
    expect(c).toMatchObject({ openingPaise: 0, receivedPaise: 1_000_000, remittedPaise: 1_000_000, closingPaise: 0, correctionsPaise: 0 });
    expect((await exp.codStatement("uk", IST("2026-12-01T00:00:00"), IST("2026-12-31T23:59:59")))[0]).toMatchObject({ remittedPaise: 1_000_000, pendingPaise: 0, status: "Remitted", utr: "UTRPAY000001" });
  });
  it("a recharge is a liability, not income; the books balance and a second run adds nothing", async () => {
    const income = async () => led.statement(await led.balances(IST("2027-03-31T00:00:00"))), before = await income();
    await db.insert(schema.recharges).values({ id: "r1", orgId: "mh", amountPaise: 500_000, payablePaise: 500_000, status: "credited", method: "manual", utr: "UTRRECH00001", paidAt: IST("2026-12-11T12:00:00"), createdAt: IST("2026-12-11T12:00:00") } as unknown as typeof schema.recharges.$inferInsert);
    await entry("mh", "recharge_credit", 500_000, IST("2026-12-11T12:00:00"), { refType: "recharge", refId: "r1" });
    await led.syncLedger();
    const after = await income();
    expect(after.incomePaise).toBe(before.incomePaise); expect(after.liabilitiesPaise - before.liabilitiesPaise).toBe(500_000); expect(after.balanced).toBe(true);
    expect((await led.syncLedger()).posted).toBe(0);
  });
  it("bank: UTR + amount match; wrong amount, second row and missing rows are shown; the same file counts once", async () => {
    const csv = (rows: string[]) => Buffer.from(["Bank statement of A/c", "Date,Narration,Ref No,Debit,Credit,Balance", ...rows].join("\n"));
    const f = csv(["11/12/2026,UPI UTRRECH00001,,,5000.00,5000.00", "08/12/2026,NEFT DELHIVERY,UTRCOD000001,,10000.00,15000.00", "10/12/2026,IMPS UTRPAY000001,,9990.00,,5010.00", "12/12/2026,UPI UTRRECH00001 again,,,5000.00,10010.00", "13/12/2026,RAZORPAY SETTLEMENT,,,976.40,10986.40"]);
    const r = await imp.importBank(f, "st.csv", "HDFC", "u1");
    expect(r).toMatchObject({ rows: 5, added: 5, matched: 2 });
    const st = async (like: string) => (await db.select().from(schema.bankLines).where(sql`narration like ${like}`))[0];
    expect(await st("%UTRPAY%")).toMatchObject({ status: "suggested", amountPaise: -999_000 }); expect(await st("%again%")).toMatchObject({ status: "duplicate" });
    await expect(imp.importBank(f, "st.csv", "HDFC", "u1")).rejects.toThrow(/already imported/);
    expect(await imp.importBank(csv(["11/12/2026,UPI UTRRECH00001,,,5000.00,5000.00", "14/12/2026,CHARGES,,10.00,,1.00"]), "b.csv", "HDFC", "u1")).toMatchObject({ added: 1 });
    await imp.resolveBank("u1", (await st("%RAZOR%")).id, { action: "settlement", grossPaise: 100_000 });
    expect(await st("%RAZOR%")).toMatchObject({ status: "matched", differencePaise: 2_360 });
    await led.syncLedger(); expect(led.statement(await led.balances(IST("2027-03-31T00:00:00"))).balanced).toBe(true);
  });
});

describe("GSTR-2B and returns", () => {
  it("matches only with portal data and explains each difference", async () => {
    const bill = (id: string, number: string, taxable: number, gstin = SUP) => ({ id, supplierName: "Courier", supplierGstin: gstin, kind: "invoice", number, docDate: IST("2026-10-15T12:00:00"), taxablePaise: taxable, cgstPaise: 0, sgstPaise: 0, utgstPaise: 0, igstPaise: Math.round(taxable * 0.18), gstPaise: Math.round(taxable * 0.18), totalPaise: Math.round(taxable * 1.18), taxPeriod: "2026-10", itcStatus: "eligible" });
    await db.insert(schema.courierBills).values([bill("b1", "INV-0012", 100_000), bill("b2", "INV-13", 200_000), bill("b3", "INV-14", 300_000)] as unknown as Array<typeof schema.courierBills.$inferInsert>);
    expect((await ret.figures("2026-10")).itcEligible.igstPaise).toBe(0); // eligible but not in GSTR-2B
    const json = JSON.stringify({ data: { rtnprd: "102026", docdata: { b2b: [{ ctin: SUP, trdnm: "Courier", inv: [{ inum: "INV/12", dt: "15-10-2026", txval: 1000, igst: 180, itcavl: "Y" }, { inum: "INV-13", dt: "15-10-2026", txval: 1900, igst: 342, itcavl: "Y" }, { inum: "ZZ-9", dt: "15-10-2026", txval: 50, igst: 9, itcavl: "Y" }] }] } } });
    await expect(imp.importTwoB(Buffer.from(json), "2b.json", "2026-11", "u1")).rejects.toThrow(/2026-10/);
    expect(await imp.importTwoB(Buffer.from(json), "2b.json", "2026-10", "u1")).toMatchObject({ documents: 3, matched: 1, missingIn2b: 1 });
    expect((await imp.twoBReport("2026-10")).rows.map((r) => r.status).sort()).toEqual(["matched", "missing_in_books", "tax_mismatch"]);
    expect((await ret.figures("2026-10")).itcEligible.igstPaise).toBe(18_000);
    // a newer file without that invoice takes the credit back
    await imp.importTwoB(Buffer.from(json.replace("INV/12", "INV/99")), "2b-new.json", "2026-10", "u1");
    expect((await ret.figures("2026-10")).itcEligible.igstPaise).toBe(0);
  });
  it("reads the portal's two-row Excel headings", () => expect(imp.twoBFromGrid([["GSTIN of supplier", "Trade/Legal name", "Invoice Details", "", "Taxable Value (₹)", "Tax Amount", "", ""], ["", "", "Invoice number", "Invoice Date", "", "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)"], [SUP, "Courier", "A1", "15/10/2026", "100", "18", "0", "0"]])[0]).toMatchObject({ number: "A1", taxable: 10_000, igst: 1_800 }));
  it("a return is filed only with ARN and proof, in order, and cannot be reopened", async () => {
    const go = (step: Parameters<typeof ret.moveFiling>[3], a = {}) => ret.moveFiling(CA, "GSTR-1", "2026-10", step, a), pdf = Buffer.from("%PDF-1.4 ack");
    await expect(go("filed")).rejects.toThrow();
    await go("verified"); await go("ca_approved"); await go("exported");
    await expect(go("filed", { arn: "123", filedOn: "2026-11-10", evidence: pdf })).rejects.toThrow(/ARN/);
    await expect(go("filed", { arn: "AA0510261234567", filedOn: "2026-11-10" })).rejects.toThrow(/acknowledgement/);
    await go("filed", { arn: "AA0510261234567", filedOn: "2026-11-10", evidence: pdf });
    await expect(go("reopen")).rejects.toThrow(/cannot be reopened/);
  });
  it("a closed month takes no more documents", async () => {
    await db.insert(schema.finPeriods).values({ period: "2026-06", status: "locked" });
    await expect(per.assertOpen(IST("2026-06-15T12:00:00"))).rejects.toThrow(/closed/);
    await ship("mh", 11_800, IST("2026-06-10T12:00:00"));
    await expect(generatePeriodInvoice("mh", periodRange("2026-06").from, periodRange("2026-06").to, { actor: null, docDate: periodRange("2026-06").to })).rejects.toThrow(/closed/);
  });
});

describe("customer downloads and access", () => {
  it("9-sheet Excel with no courier cost; ZIP keeps tax invoices apart from statements", async () => {
    const w = await exp.customerWorkbook("uk", IST("2026-04-01T00:00:00"), IST("2027-03-31T23:59:59")), wb = new (await import("exceljs")).default.Workbook();
    await wb.xlsx.load(w.buffer as unknown as ArrayBuffer);
    expect(wb.worksheets).toHaveLength(9);
    const text = JSON.stringify(wb.worksheets.map((s) => s.getSheetValues()));
    expect(text).not.toMatch(/43\.21|margin|Shop mh/i); expect(text).toMatch(/Not verified/);
    const zip = (await exp.build("uk", { from: "2026-04-01", to: "2027-03-31", format: "package" })).data.toString("latin1");
    expect(zip.includes("1-GST-Documents/Tax-Invoices")).toBe(true); expect(zip.includes("2-Statements-NOT-TAX-INVOICES/COD_Settlement")).toBe(true);
  });
  it("one PDF of many, and the same invoice every time it is downloaded", async () => {
    const p = { from: "2026-10-01", to: "2027-03-31", format: "pdf" as const }, a = await exp.build("uk", p);
    expect((await PDFDocument.load(a.data)).getPageCount()).toBeGreaterThanOrEqual(2);
    const [x] = await documents("uk", from, to); expect((await documents("uk", from, to))[0]).toEqual(x);
  });
  it("a customer never gets another customer's document, file or GSTIN", async () => {
    const other = (await documents("mh", from, to))[0].id;
    await expect(exp.build("uk", { from: "2026-10-01", to: "2026-10-31", format: "pdf", ids: [other] })).rejects.toThrow(/No documents/);
    const id = await exp.requestExport({ userId: "c", kind: "customer" }, "mh", { from: "2026-10-01", to: "2026-10-31", format: "zip" }); await exp.runExport(id);
    expect(await exp.exportFile(id, "mh")).not.toBeNull(); expect(await exp.exportFile(id, "uk")).toBeNull(); expect(await exp.exportFile(id, null)).toBeNull();
  });
  it("GST profile: checks the State, keeps several GSTINs, never touches old invoices", async () => {
    const a = { legalName: "Shop UK", line1: "1 Road", city: "Pune", state: "Maharashtra", pincode: "411001" }, by = { userId: "c", kind: "customer" as const }, mh2 = good("27AABCS5678R1Z");
    await expect(reg.saveRegistration("uk", by, { ...a, gstin: mh2, state: "Delhi" })).rejects.toThrow(/registered in/);
    await reg.saveRegistration("uk", by, { ...a, gstin: mh2 }); await reg.makeDefault("uk", by, mh2);
    expect((await reg.registrations("uk")).map((r) => [r.gstin, r.isDefault])).toEqual([[mh2, true], [UK, false]]);
    expect((await documents("uk", from, to))[0].tax.recipientGstin).toBe(UK);
  });
  it("API: logged-out, wrong role and CA limits", async () => {
    const admin = await import("@/app/api/admin/gst-accounts/route"), portal = await import("@/app/api/portal/billing/gst/route");
    const post = (b: object) => admin.POST(new Request("http://x/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }));
    who = null; staff = null;
    expect((await portal.GET(new Request("http://x/?format=xlsx"))).status).toBe(401);
    expect((await post({ op: "live", on: "yes" })).status).toBe(403); expect((await admin.GET(new Request("http://x/?draft=1"))).status).toBe(403);
    staff = { userId: "u_ca", role: "ca" };
    expect((await post({ op: "live", on: "no" })).status).toBe(403); expect((await post({ op: "draft_create", orgId: "uk1", from: "2026-10-01", to: "2026-10-31" })).status).toBe(403);
    expect((await post({ op: "checks", period: "2026-10" })).status).toBe(200);
    staff = { userId: "u_f", role: "finance" };
    expect((await post({ op: "approval", topic: "eco", decision: "approved", choice: "not_applicable", caName: "CA Test", reference: "Letter" })).status).toBe(403);
  });
  it("dashboard numbers equal the invoices", async () => {
    const c = await dash.cards(from, to, IST("2026-12-22T12:00:00")), o = (await outward(from, to)).totals;
    expect(c.selected.taxablePaise).toBe(o.taxablePaise); expect(c.selected.gstPaise).toBe(o.cgstPaise + o.sgstPaise + o.utgstPaise + o.igstPaise);
    expect(periodOf(from)).toBe("2026-10"); await dash.charts(from, to); await dash.dailyFinance(IST("2026-12-22T12:00:00"));
  });
});
