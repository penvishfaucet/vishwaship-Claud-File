import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Risk ratio at booking (owner 2026-12-04): per courier delivery / pickup / RTO on the buyer's PIN, and the buyer's COD risk.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const I = await import("./insights");
const { courierScores, parseCourier } = await import("./providers/shiprocket");
const { bestCarrierOf } = await import("@/components/portal/DeliveryInsights");

const A = "org_risk_a", B = "org_risk_b";
let n = 0;
async function ship(org: string, o: { pin: string; mobile: string; cod: boolean; carrier: string; name: string; status: string; daysAgo?: number }) {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `or${i}`, orgId: org, orderNumber: `VS-R${i}`, mode: "B2C", paymentType: o.cod ? "cod" : "prepaid", codAmountPaise: o.cod ? 50000 : 0, declaredValuePaise: 50000,
    consignee: { name: "Buyer", mobile: o.mobile, line1: "x", city: "Jaipur", state: "RJ", pincode: o.pin }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `sr${i}`, orgId: org, orderId: `or${i}`, providerAccountId: "pa_r", provider: "demo", carrierCode: o.carrier, carrierName: o.name, serviceName: "Surface",
    awb: `AWBR${i}`, bookingStatus: "confirmed", status: o.status, quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
  if (o.daysAgo) await db.execute(sql`update shipments set created_at = now() - make_interval(days => ${o.daysAgo}) where id = ${`sr${i}`}`);
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: A, name: "A", businessName: "A" }, { id: B, name: "B", businessName: "B" }]);
  await db.insert(schema.providerAccounts).values({ id: "pa_r", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  // PIN 302001: "Rapid" booked through two courier partners (sm- / sr- prefixes) = one courier; 8 finished, 6 delivered
  for (let k = 0; k < 8; k++) await ship(k % 2 ? A : B, { pin: "302001", mobile: `98000000${10 + k}`, cod: false, carrier: k % 2 ? "sm-rapid" : "sr-rapid", name: "Rapid", status: k < 6 ? "delivered" : "rto_delivered", daysAgo: 5 });
  // one booked 5 days ago and never picked up; one booked today (not due yet)
  await ship(A, { pin: "302001", mobile: "9800000099", cod: false, carrier: "sm-rapid", name: "Rapid", status: "pickup_pending", daysAgo: 5 });
  await ship(A, { pin: "302001", mobile: "9800000098", cod: false, carrier: "sm-rapid", name: "Rapid", status: "booked" });
  // Delhivery on the same PIN: 5 of 5 delivered
  for (let k = 0; k < 5; k++) await ship(A, { pin: "302001", mobile: `97000000${10 + k}`, cod: false, carrier: "delhivery", name: "Delhivery", status: "delivered", daysAgo: 4 });
});

describe("courier ratios for the delivery PIN", () => {
  it("delivery, RTO and pickup %, the same courier merged across courier partners", async () => {
    I._clearInsightsCache();
    const s = await I.pinInsights("302001");
    expect(s.rapid).toMatchObject({ carrierCode: "rapid", delivered: 6, rto: 2, finished: 8, deliveredPct: 75, rtoPct: 25, scope: "pin" });
    // 8 finished + 1 overdue pickup are due; the one booked today is not counted yet → 8 of 9 picked up
    expect(s.rapid).toMatchObject({ pickupDue: 9, pickedUp: 8, pickupPct: 88.9 });
    expect(s.delhivery).toMatchObject({ deliveredPct: 100, rtoPct: 0, pickupPct: 100 });
    expect(s["sm-rapid"]).toBeUndefined();
  });
  it("best courier: our history first, else the courier partner's delivery score; nothing to compare = none", () => {
    const ins = { carriers: { rapid: { carrierCode: "rapid", deliveredPct: 75, rtoPct: 25, finished: 8 }, delhivery: { carrierCode: "delhivery", deliveredPct: 100, rtoPct: 0, finished: 5 } }, buyer: null } as never;
    expect(bestCarrierOf([{ carrierCode: "sr-rapid" }, { carrierCode: "delhivery" }], ins)).toBe("delhivery");
    expect(bestCarrierOf([{ carrierCode: "sr-x", scores: { delivery: 4.1 } }, { carrierCode: "sr-y", scores: { delivery: 4.6 } }], null)).toBe("y");
    expect(bestCarrierOf([{ carrierCode: "sr-x", scores: { delivery: 4.1 } }, { carrierCode: "sr-y" }], null)).toBeNull(); // one score: nothing to compare
    expect(bestCarrierOf([{ carrierCode: "sr-x", scores: { delivery: 4 } }, { carrierCode: "sr-y", scores: { delivery: 4 } }], null)).toBeNull(); // a tie is no "best"
  });
  it("a PIN with no history gives nothing (never invented)", async () => {
    expect(await I.pinInsights("560001")).toEqual({});
    expect(await I.pinInsights("12345")).toEqual({});
  });
});

describe("buyer COD risk by mobile number, across all clients", () => {
  it("Low / Medium / High from delivered vs returned COD orders", () => {
    expect(I.codRiskOf(0, 0)).toBe("new");
    expect(I.codRiskOf(5, 0)).toBe("low");
    expect(I.codRiskOf(9, 1)).toBe("low");
    expect(I.codRiskOf(4, 1)).toBe("medium");
    expect(I.codRiskOf(0, 1)).toBe("medium"); // one return alone is not a verdict
    expect(I.codRiskOf(1, 1)).toBe("high");
    expect(I.codRiskOf(1, 3)).toBe("high");
  });
  it("counts the buyer's COD orders with every client; prepaid orders do not change the COD risk", async () => {
    const m = "9123456780";
    await ship(A, { pin: "110001", mobile: `+91 ${m}`, cod: true, carrier: "delhivery", name: "Delhivery", status: "rto_delivered" });
    await ship(B, { pin: "110002", mobile: m, cod: true, carrier: "dtdc", name: "DTDC", status: "rto_in_transit" });
    await ship(B, { pin: "110002", mobile: `0${m}`, cod: true, carrier: "dtdc", name: "DTDC", status: "delivered" });
    await ship(A, { pin: "110001", mobile: m, cod: false, carrier: "delhivery", name: "Delhivery", status: "delivered" });
    I._clearInsightsCache();
    const b = await I.buyerInsights(m);
    expect(b).toMatchObject({ codOrders: 3, codDelivered: 1, codReturned: 2, codRisk: "high", delivered: 2, returned: 2 });
    expect((await I.buyerInsights("9000000001"))?.codRisk).toBe("new");
    expect(await I.buyerInsights("12345")).toBeNull();
  });
  it("cached for a few minutes, so repeated lookups while choosing a courier do not hit the database again", async () => {
    const m = "9988776655";
    I._clearInsightsCache();
    expect((await I.buyerInsights(m))?.codRisk).toBe("new");
    await ship(A, { pin: "110001", mobile: m, cod: true, carrier: "delhivery", name: "Delhivery", status: "delivered" });
    expect((await I.buyerInsights(m))?.codRisk).toBe("new"); // cached
    I._clearInsightsCache();
    expect((await I.buyerInsights(m))?.codRisk).toBe("low");
  });
});

describe("courier partner scores from the rate reply", () => {
  it("reads delivery / pickup / RTO / overall out of 5 only when the reply states a number above 0 up to 5", () => {
    expect(courierScores({ delivery_performance: 4.46, pickup_performance: "4.8", rto_performance: 3.9, rating: 4.2 })).toEqual({ delivery: 4.5, pickup: 4.8, rto: 3.9, overall: 4.2 });
    expect(courierScores({ delivery_performance: 4.1, rating: 87 })).toEqual({ delivery: 4.1 }); // 87 is not on the 0–5 scale: dropped
    expect(courierScores({ delivery_performance: "", pickup_performance: null, rto_performance: 0 })).toBeNull(); // blank / 0 = not rated
    expect(courierScores({})).toBeNull();
  });
  it("the quote carries the scores; a reply without them gives a quote without scores", () => {
    const row = { courier_company_id: 12, courier_name: "Xpressbees Surface", rate: 80, delivery_performance: 4.3, rto_performance: 4.0 };
    const p = parseCourier(row, { cod: false, gstTreatment: "exclusive", actualGrams: 500 });
    expect("quote" in p && p.quote.scores).toEqual({ delivery: 4.3, rto: 4.0 });
    const q = parseCourier({ courier_company_id: 12, courier_name: "Xpressbees Surface", rate: 80 }, { cod: false, gstTreatment: "exclusive", actualGrams: 500 });
    expect("quote" in q && q.quote.scores).toBeUndefined();
  });
});

describe("delivery history from the courier partners (owner 2026-12-04)", () => {
  it("reads a panel export by its headers: delivery PIN (not the pickup PIN), buyer phone, COD, status, courier", async () => {
    const H = await import("./risk/partner-history");
    const csv = [
      "Shipments report,,,,,,,,",
      "Order ID,AWB Number,Pickup Pincode,Customer Pincode,Customer Phone,Payment Mode,Courier,Current Status,Order Date",
      "A1,SMX100001,122001,302001,+91 98765 43210,COD,Xpressbees Surface,Delivered,28-11-2026",
      "A2,SMX100002,122001,302001,9876543210,COD,Xpressbees Surface,RTO Delivered,27-11-2026",
      "A3,SMX100003,122001,302001,9876543210,Prepaid,Delhivery Surface,In Transit,26-11-2026",
      "A4,,122001,302001,9876543210,Prepaid,Delhivery,Delivered,26-11-2026",
      "A5,SMX100005,122001,30200,9876543210,Prepaid,Delhivery,Delivered,26-11-2026",
    ].join("\n");
    const chk = await H.importHistoryFile("shipmozo", Buffer.from(csv), false);
    expect(chk).toMatchObject({ rows: 5, usable: 3, saved: 0, skipped: { "no AWB": 1, "no delivery PIN": 1 } });
    expect(chk.columns).toMatchObject({ awb: "AWB Number", pincode: "Customer Pincode", mobile: "Customer Phone", status: "Current Status", courier: "Courier" });
    expect(chk.sample[0]).toMatchObject({ awb: "SMX100001", pincode: "302001", courier: "Xpressbees", outcome: "delivered", cod: true });
    expect(chk.sample[1]).toMatchObject({ outcome: "rto" });
    const db2 = (await import("@/server/db/client")).getDb;
    expect((await (await db2()).select().from(schema.partnerShipments)).length).toBe(0); // check saves nothing
    const saved = await H.importHistoryFile("shipmozo", Buffer.from(csv), true);
    expect(saved.saved).toBe(3);
    expect((await H.importHistoryFile("shipmozo", Buffer.from(csv), true)).saved).toBe(3); // again: same rows, updated not doubled
    expect((await (await db2()).select().from(schema.partnerShipments)).length).toBe(3);
    expect((await H.importHistoryFile("velocity", Buffer.from("a,b\n1,2"), false)).error).toMatch(/AWB and Status/);
  });
  it("adds them to the PIN ratios and the buyer's COD risk; an AWB also booked through Vishwaship counts once", async () => {
    const H = await import("./risk/partner-history");
    // AWBR10 is one of ours (a Delhivery shipment to 302001): the partner's copy must not count again
    const dup = H.toRow("shiprocket", { awb: "AWBR10", pincode: "302001", mobile: "9876543210", payment: "cod", status: "DELIVERED", courier: "Delhivery" }, "api");
    expect(dup).toMatchObject({ awb: "AWBR10" });
    await H.saveRows([dup as never]);
    I._clearInsightsCache();
    const s = await I.pinInsights("302001");
    expect(s.rapid).toMatchObject({ delivered: 6, rto: 2 }); // unchanged
    expect(s.delhivery).toMatchObject({ delivered: 5, finished: 5 }); // the partner's copy of AWBR10 not counted again
    // Xpressbees: 2 finished at this PIN from the partner file — below 5, so the 3-digit area is tried, also below 5
    expect(s.xpressbees).toBeUndefined();
    const b = await I.buyerInsights("9876543210");
    expect(b).toMatchObject({ codDelivered: 1, codReturned: 1, codRisk: "high", delivered: 1, returned: 1 }); // the prepaid in-transit one is still open
  });
  it("partner rows reach the 5-shipment minimum together with ours", async () => {
    const H = await import("./risk/partner-history");
    const rows = [1, 2, 3].map((k) => H.toRow("velocity", { awb: `VLX20000${k}`, pincode: "302001", status: k === 3 ? "rto_delivered" : "delivered", courier: "Xpressbees" }, "file"));
    await H.saveRows(rows as never);
    I._clearInsightsCache();
    // Shipmozo file: 1 delivered + 1 RTO; Velocity file: 2 delivered + 1 RTO → 5 finished
    expect((await I.pinInsights("302001")).xpressbees).toMatchObject({ delivered: 3, rto: 2, finished: 5, deliveredPct: 60, scope: "pin" });
  });
  it("Shiprocket order list: one row per shipment with an AWB; outcome from the status", async () => {
    const H = await import("./risk/partner-history");
    const rows = H.rowsFromShiprocketOrder({ id: 1, customer_pincode: "560001", customer_phone: "9123412345", payment_method: "cod", status: "RTO DELIVERED", created_at: "01 Dec 2026, 10:15 AM", shipments: [{ id: 9, awb: "141123456789", courier: "Delhivery Surface" }] });
    expect(rows[0]).toMatchObject({ provider: "shiprocket", awb: "141123456789", pincode: "560001", cod: true, carrierKey: "delhivery", outcome: "rto", picked: true, source: "api" });
    expect(H.rowsFromShiprocketOrder({ customer_pincode: "560001", status: "NEW", shipments: [{ id: 9, awb: "" }] })[0]).toEqual({ skip: "no AWB" });
    expect(H.outcomeOf("PICKUP SCHEDULED")).toEqual({ outcome: "open", picked: false });
    expect(H.outcomeOf("IN TRANSIT")).toEqual({ outcome: "open", picked: true });
    expect(H.outcomeOf("CANCELED")).toEqual({ outcome: "cancelled", picked: false });
    expect(H.outcomeOf("")).toBeNull();
    expect(H.mobileHash("+91 91234 12345")).toBe(H.mobileHash("9123412345"));
    expect(H.mobileHash("123")).toBeNull();
  });
});
