import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { inflateSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fyOf, LiteReceiptInput, LiteSellerInput, marginOn, receiptTax, toMargin } from "@/lib/franchise-lite";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
let who: { orgId: string; userId: string } | null = null;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ apiCustomer: async () => (who ? { ...who, impersonatorId: null, impersonatorKind: null } : null) }));
const L = await import("./service");
const { receiptPdf } = await import("./pdf");
const api = await import("@/app/api/portal/franchise-lite/receipts/[shipmentId]/route");
const settings = await import("@/app/api/portal/franchise-lite/settings/route");

/** Text of a pdf-lib file: inflate the streams and read the hex strings drawn on the page. */
function pdfText(b: Uint8Array) {
  const s = Buffer.from(b).toString("latin1"); let out = "";
  for (const m of s.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let t: string; try { t = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { continue; }
    for (const h of t.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) out += Buffer.from(h[1], "hex").toString("latin1") + "\n";
  }
  return out;
}
const GST_UK = "05CZSPP7978K3Z3";
const seller = { name: "Lite Couriers", gstin: GST_UK, address: "12 Test Road, Haridwar", state: "Uttarakhand", phone: "9876543210", email: "", prefix: "LC", terms: "" };
const ship = (id: string, orgId: string, extra: object = {}) => db.insert(schema.orders).values({ id: `o_${id}`, orgId, orderNumber: `N-${id}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 100_000, status: "booked", consignee: { name: "Asha Rani", mobile: "9000000001", line1: "5 MG Road", city: "Pune", state: "Maharashtra", pincode: "411001" } } as never)
  .then(() => db.insert(schema.shipments).values({ id, orgId, orderId: `o_${id}`, providerAccountId: "pa", provider: "demo", carrierCode: "x", carrierName: "Delhivery", serviceName: "Surface", bookingStatus: "confirmed", quoteId: "q", sellPaise: 5_963, costPaise: 4_000, liteMarginPaise: 2_037, chargeableWeightGrams: 500, awb: `AWB${id}`, ...extra } as never));
const at = (id: string) => ({ params: Promise.resolve({ shipmentId: id }) });
const post = (id: string, body: object) => api.POST(new Request("http://x/", { method: "POST", body: JSON.stringify(body) }), at(id));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const id of ["lite", "off", "lite2"]) await db.insert(schema.orgs).values({ id, name: id, businessName: `${id} shop` });
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "demo", label: "demo", category: "aggregator" } as never);
  for (const orgId of ["lite", "lite2"]) await db.insert(schema.featureOverrides).values({ id: `f_${orgId}`, orgId, module: "franchise_lite", enabled: true });
  await ship("s1", "lite"); await ship("s2", "lite"); await ship("s3", "lite"); await ship("z1", "lite2");
  await ship("s4", "lite", { bookingStatus: "cancelled", status: "cancelled" });
}, 180_000);

describe("margin", () => {
  it("percent plus rupees; nothing on a free booking", () => {
    expect(marginOn(10_000, { bps: 1500, flatPaise: 2000 })).toBe(3_500);
    expect(marginOn(0, { bps: 1500, flatPaise: 2000 })).toBe(0);
    expect(toMargin({ percent: 12.5, rupees: 10.5 })).toEqual({ bps: 1250, flatPaise: 1050 });
  });
  it("only an account Admin switched on has one, and it is its own", async () => {
    await L.saveMargin("lite", { bps: 1000, flatPaise: 500 }, "u");
    await L.saveMargin("off", { bps: 1000, flatPaise: 500 }, "u");
    expect(await L.liteMarginFor("lite", 10_000)).toBe(1_500);
    expect(await L.liteMarginFor("off", 10_000)).toBe(0);
    expect(await L.liteMarginFor("lite2", 10_000)).toBe(0);
    expect(await L.liteMargin("off")).toBeNull();
  });
  it("the API refuses accounts without the switch and wrong numbers", async () => {
    const call = (b: object) => settings.POST(new Request("http://x/", { method: "POST", body: JSON.stringify(b) }));
    who = null; expect((await call({ margin: { percent: 5, rupees: 0 } })).status).toBe(401);
    who = { orgId: "off", userId: "u" }; expect((await call({ margin: { percent: 5, rupees: 0 } })).status).toBe(403);
    who = { orgId: "lite", userId: "u" };
    expect((await call({ margin: { percent: -5, rupees: 0 } })).status).toBe(422);
    expect((await call({ margin: { percent: 20, rupees: 0 }, seller })).status).toBe(200);
    expect(await L.liteMargin("lite")).toEqual({ bps: 2000, flatPaise: 0 });
  });
});

describe("GST on the bill", () => {
  const d = { amountRupees: 118, gstPercent: 18, gstin: "", state: "Maharashtra" };
  it("GST is inside the amount: IGST to another state, CGST + SGST in the same one", () => {
    expect(receiptTax(d, seller)).toMatchObject({ totalPaise: 11_800, taxablePaise: 10_000, igstPaise: 1_800, cgstPaise: 0 });
    expect(receiptTax({ ...d, state: "Uttarakhand" }, seller)).toMatchObject({ taxablePaise: 10_000, igstPaise: 0, cgstPaise: 900, sgstPaise: 900 });
  });
  it("a seller without a GSTIN shows no GST", () => expect(receiptTax(d, { gstin: "", state: "Delhi" })).toEqual({ registered: false, totalPaise: 11_800 }));
  it("checks what is typed", () => {
    expect(LiteSellerInput.safeParse({ ...seller, gstin: "05CZSPP7978K3Z4" }).success).toBe(false);
    expect(LiteSellerInput.safeParse({ ...seller, address: "" }).success).toBe(false);
    expect(LiteSellerInput.safeParse({ ...seller, name: "हरिद्वार कूरियर" }).success).toBe(false);
    expect(LiteSellerInput.parse({ ...seller, name: "A – B’s ₹ shop" }).name).toBe("A - B's Rs.  shop");
    expect([fyOf("2027-03-31"), fyOf("2027-04-01")]).toEqual(["26-27", "27-28"]);
  });
});

describe("receipt", () => {
  it("is filled in the receiver's name with the price including the margin", async () => {
    const r = await L.receiptFor("lite", "s1");
    expect(r!.data).toMatchObject({ name: "Asha Rani", state: "Maharashtra", amountRupees: 80 });
    expect(LiteReceiptInput.safeParse(r!.data).success).toBe(true);
    expect(await L.receiptFor("lite2", "s1")).toBeNull();
  });
  it("PDF: seller, customer and total are on it; our price, the margin and our name are not", async () => {
    const r = await L.receiptFor("lite", "s1");
    who = { orgId: "lite", userId: "u" };
    expect((await api.GET(new Request("http://x/"), at("s1"))).status).toBe(404);
    expect((await post("s1", r!.data)).status).toBe(200);
    const res = await api.GET(new Request("http://x/?download=1"), at("s1"));
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="LC-\d\d-\d\d-0001\.pdf"$/);
    const bytes = new Uint8Array(await res.arrayBuffer()), t = pdfText(bytes);
    for (const x of ["TAX INVOICE", "Lite Couriers", `GSTIN: ${GST_UK}`, "Asha Rani", "Rs. 80.00", "67.80", "12.20"]) expect(t).toContain(x);
    for (const x of ["59.63", "20.37", "margin"]) expect(t).not.toContain(x);
    expect(t + Buffer.from(bytes).toString("latin1")).not.toMatch(/vishwaship/i);
  });
  it("numbers run on without gaps, also when two are saved together; a change keeps the number", async () => {
    const [a, b] = await Promise.all(["s2", "s3"].map(async (id) => L.saveReceipt("lite", id, (await L.receiptFor("lite", id))!.data, "u")));
    expect([a, b].map((x) => (x.ok ? x.number.slice(-4) : x.message)).sort()).toEqual(["0002", "0003"]);
    const d = (await L.receiptFor("lite", "s2"))!, again = await L.saveReceipt("lite", "s2", { ...d.data, name: "New Name", amountRupees: 95 }, "u");
    expect(again).toEqual({ ok: true, number: d.number });
    expect((await L.receiptFor("lite", "s2"))!.data).toMatchObject({ name: "New Name", amountRupees: 95 });
  });
  it("a saved bill keeps the seller details it was made with", async () => {
    await L.saveSeller("lite", { ...seller, name: "Other Name" }, "u");
    expect((await L.receiptFor("lite", "s1"))!.seller!.name).toBe("Lite Couriers");
  });
  it("not for a cancelled parcel or another account's parcel", async () => {
    who = { orgId: "lite", userId: "u" };
    const d = (await L.receiptFor("lite", "s2"))!.data;
    expect((await post("s4", d)).status).toBe(409);
    expect((await post("z1", d)).status).toBe(404);
    who = { orgId: "off", userId: "u" }; expect((await post("s1", d)).status).toBe(403);
    expect(await db.select().from(schema.franchiseLiteReceipts).where(eq(schema.franchiseLiteReceipts.shipmentId, "z1"))).toEqual([]);
  });
  it("a long bill still fits and opens", async () => {
    const long = "A".repeat(119);
    const pdf = await receiptPdf("LC/26-27/0009", { date: "2026-12-26", name: long, gstin: "", address: "word ".repeat(59), state: "Goa", phone: "9", description: "x ".repeat(99), sac: "996812", amountRupees: 1234567.89, gstPercent: 18, payment: "Not paid yet", note: "n ".repeat(149) }, { ...seller, name: long, terms: "t ".repeat(299) });
    expect(pdf.length).toBeGreaterThan(1000);
  });
});
