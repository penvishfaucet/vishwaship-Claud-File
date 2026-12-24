import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const { encryptJson } = await import("@/server/security/crypto");
const { getAdapter } = await import("@/server/providers/registry");
const { partnerCodeFor } = await import("@/server/carriers/specs");
const { pickMarkup } = await import("@/server/pricing/engine");
const { getQuotes, loadMarkupRows } = await import("@/server/quotes/service");
const { hideProviders } = await import("@/server/customer-safe");
const { serviceKey, EXPECTED_SERVICES } = await import("@/server/quotes/public-rates");
const panel = await import("@/server/weight/shipmozo-panel");
const { sweepShipmozoCancels } = await import("@/server/shipments/partner-cancel");

const caps = Object.fromEntries(["authenticate", "quote", "book", "label", "track"].map((c) => [c, { state: "live_verified" }]));
/** Shipmozo's rate answer depends on whose key asks: ₹100 on the first account, ₹80 on the second. */
const keysSeen: string[] = [];
let newCost = 80;
vi.mock("@/server/security/safe-fetch", () => ({ safeFetch: async (_u: string, init: RequestInit) => {
  const key = new Headers(init.headers).get("public-key") ?? ""; keysSeen.push(key);
  const cost = key === "new-pub" ? newCost : 100;
  return new Response(JSON.stringify({ result: "1", message: "Success", data: [{ id: 7, name: "Xpressbees Surface 0.5 KG", before_tax_total_charges: cost, gst: cost * 0.18, total_charges: cost * 1.18, estimated_delivery: "3 days" }] }), { status: 200 });
} }));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  const base = { adapter: "shipmozo", category: "shipping", mode: "live", status: "enabled", capabilities: caps };
  await db.insert(schema.providerAccounts).values({ ...base, id: "pa_old", label: "Shipmozo B2C", configPublic: { service: "B2C", gstTreatment: "exclusive" }, secretsEnc: encryptJson({ live: { publicKey: "old-pub", privateKey: "old-prv" } }) });
}, 120_000);

const req = { mode: "B2C" as const, originPincode: "249401", destinationPincode: "110001", paymentType: "prepaid" as const, declaredValue: 100_000, packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };

describe("Shipmozo Plus (second Shipmozo account)", () => {
  it("migration adds both services switched off, with their own codes, at 25%", async () => {
    const rows = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.adapter, "shipmozo_plus"));
    expect(rows.map((r) => [r.label, r.status, r.secretsEnc, partnerCodeFor(r.adapter, r.configPublic as Record<string, unknown>)]).sort()).toEqual([["Shipmozo Plus B2B", "disabled", null, "VPLUS02B2B"], ["Shipmozo Plus B2C", "disabled", null, "VPLUS01B2C"]]);
    expect(partnerCodeFor("shipmozo", { service: "B2C" })).toBe("VISW001B2C");
    const m = await loadMarkupRows();
    for (const mode of ["B2C", "B2B"] as const) expect(pickMarkup(m, "shipmozo_plus", mode, null).bps).toBe(2500);
    const lists = await db.select().from(schema.priceLists);
    for (const l of lists) expect((l.margins as Record<string, number>)["shipmozo_plus:B2C"]).toBe(l.isDefault ? 2500 : undefined);
    expect(await db.select().from(schema.markupRules).where(like(schema.markupRules.provider, "shipmozo_plus%"))).toHaveLength(2);
  });

  it("not switched on = no rates; switched on = own keys, own cost, own 25%, and the first account is unchanged", async () => {
    const before = (await getQuotes(req, null, { persist: false })).offers;
    expect(before.map((o) => o.provider)).toEqual(["shipmozo"]);
    await db.update(schema.providerAccounts).set({ status: "enabled", capabilities: caps, secretsEnc: encryptJson({ live: { publicKey: "new-pub", privateKey: "new-prv" } }) }).where(eq(schema.providerAccounts.id, "pa_shipmozo_plus_b2c"));
    // the same courier service from two accounts: the customer sees the cheaper one (existing rule)
    const { offers } = await getQuotes(req, null, { persist: false });
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ provider: "shipmozo_plus" });
    newCost = 100; // 100 + 25% is dearer than the first account
    expect((await getQuotes(req, null, { persist: false })).offers.map((o) => o.provider)).toEqual(["shipmozo"]);
    newCost = 80;
    const [plus] = (await getQuotes(req, null, { persist: false, onlyAccountId: "pa_shipmozo_plus_b2c" })).offers;
    const [old] = (await getQuotes(req, null, { persist: false, onlyAccountId: "pa_old" })).offers;
    expect(plus).toMatchObject({ costPreTax: 8_000, sellingSubtotal: 10_000, providerAccountId: "pa_shipmozo_plus_b2c" });
    expect([old.costPreTax, old.sellingSubtotal]).toEqual([before[0].costPreTax, before[0].sellingSubtotal]);
    expect(new Set(keysSeen)).toEqual(new Set(["old-pub", "new-pub"]));
  });

  it("customers never see the name; the calculator lists both services", () => {
    expect(getAdapter("shipmozo_plus")!.key).toBe("shipmozo_plus");
    expect(getAdapter("shipmozo")!.key).toBe("shipmozo");
    expect(hideProviders("Shipmozo Plus refused, shipmozo_plus down")).not.toMatch(/mozo|plus/i);
    for (const mode of ["B2C", "B2B"] as const) expect(EXPECTED_SERVICES.some((s) => s.key === serviceKey("shipmozo_plus", mode))).toBe(true);
  });

  it("each account has its own panel login", async () => {
    await panel.savePanelLogin("second@example.com", "secret-pass", "st", "shipmozo_plus");
    expect(await panel.panelStatus("shipmozo_plus")).toMatchObject({ configured: true, email: "second@example.com" });
    expect(await panel.panelStatus()).toMatchObject({ configured: false });
    expect(await panel.panelSession(fetch)).toMatchObject({ missing: true });
  });

  it("the cancel check reads only its own account's shipments with its own login", async () => {
    await db.insert(schema.orgs).values({ id: "org_p", name: "C", businessName: "C" });
    for (const [n, provider, pa] of [["1", "shipmozo", "pa_old"], ["2", "shipmozo_plus", "pa_shipmozo_plus_b2c"]]) {
      await db.insert(schema.orders).values({ id: `o_${n}`, orgId: "org_p", orderNumber: `VS${n}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
      await db.insert(schema.quotes).values({ id: `q_${n}`, orgId: "org_p", provider, carrierCode: "xpressbees", serviceName: "Surface", mode: "B2C", request: {}, priced: {}, totalPaise: 1, expiresAt: new Date() });
      await db.insert(schema.shipments).values({ id: `s_${n}`, orgId: "org_p", orderId: `o_${n}`, quoteId: `q_${n}`, providerAccountId: pa, provider, carrierCode: "xpressbees", carrierName: "Xpressbees", serviceName: "Surface", awb: `1234567890${n}`, bookingStatus: "confirmed", status: "pickup_pending", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
    }
    const f = vi.fn(async (url: string) => ({ status: 200, json: async () => (String(url).includes("/login") ? { data: { auth_key: "t" } } : String(url).includes("page=1&") ? { data: { data: [{ narration: "Order Cancel amount Received", awb_number: "12345678901" }, { narration: "Order Cancel amount Received", awb_number: "12345678902" }] } } : { data: [] }) })) as unknown as typeof fetch;
    const r = await sweepShipmozoCancels({ commit: false, account: "shipmozo_plus", fetchImpl: f });
    expect(r).toMatchObject({ checked: 1, cancelled: ["VS2 (12345678902)"] });
    expect((await sweepShipmozoCancels({ commit: false, fetchImpl: f })).message).toMatch(/not saved/);
  });
});
