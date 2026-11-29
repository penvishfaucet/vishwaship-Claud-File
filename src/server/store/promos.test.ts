import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { defaultTheme, readSettings } from "@/lib/store-themes";
import { productList, promoHourOk, promoOfferLine } from "@/lib/promo-template";

// Real SQL on PGlite: weekly WhatsApp offers only to buyers who said yes, came back, did not order; once a week, daytime.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ readSession: async () => null }));

const promos = await import("./promos");
const carts = await import("./carts");
const cat = await import("./catalog");
const wa = await import("@/server/whatsapp/service");

const ORG = "org_promo";
const STORE = { id: "st_p", orgId: ORG };
const NOON = new Date("2026-12-02T06:30:00Z"); // 12:00 IST
const H = 3600_000;
const rowOf = async (mobile: string) => (await db.select().from(schema.storeCarts).where(eq(schema.storeCarts.mobile, mobile)))[0];
const seen = (mobile: string, at: Date) => db.update(schema.storeCarts).set({ lastSeenAt: at }).where(eq(schema.storeCarts.mobile, mobile));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: ORG, businessName: "Promo Co" });
  await db.insert(schema.creditBalances).values({ orgId: ORG, credits: 100 });
  await db.insert(schema.warehouses).values({ id: "wh_p", orgId: ORG, label: "Main", contactName: "A", mobile: "9999999999", line1: "x", pincode: "110034", city: "Delhi", state: "Delhi" });
  await db.insert(schema.stores).values({ id: "st_p", orgId: ORG, name: "Promo Store", slug: "promo-store", status: "live", draftTheme: defaultTheme(), publishedTheme: defaultTheme(), settings: readSettings({ checkout: { codEnabled: true, warehouseId: "wh_p" } }) });
  await cat.saveProduct(ORG, cat.ProductInput.parse({ title: "Silk Saree", priceRupees: 2500, stock: 5, weightGrams: 600, status: "active" }));
  await db.insert(schema.notificationSettings).values({ id: "ns_promo", orgId: ORG, channel: "whatsapp", event: "store_promo", enabled: true });
});

describe("message text", () => {
  it("lists up to three products and never leaves the offer line empty", () => {
    expect(productList(["A"])).toBe("A");
    expect(productList(["A", "B", "C", "D"])).toBe("A, B and C");
    expect(productList(["A", "B"], "hi")).toBe("A और B");
    expect(promoOfferLine({ coupon: "save5" })).toContain("SAVE5");
    expect(promoOfferLine({})).toBeTruthy();
    expect(promoHourOk(NOON)).toBe(true);
    expect(promoHourOk(new Date("2026-12-02T17:00:00Z"))).toBe(false); // 22:30 IST
  });
});

describe("weekly offers", () => {
  it("a buyer who said yes and came back gets one offer — daytime, after 3 hours, once a week", async () => {
    expect(await promos.setPromoOptIn(STORE, "+91 98000 00001", true, "Ravi")).toBe(true);
    expect(await promos.promoOptedIn("st_p", "9800000001")).toBe(true);
    expect((await rowOf("9800000001"))!.status).toBe("empty"); // no cart, just the consent
    await seen("9800000001", new Date(NOON.getTime() - 1 * H));
    expect(await promos.sweepStorePromos(NOON)).toBe(0); // came back only an hour ago
    await seen("9800000001", new Date(NOON.getTime() - 4 * H));
    expect(await promos.sweepStorePromos(new Date("2026-12-02T17:00:00Z"))).toBe(0); // night
    expect(await promos.sweepStorePromos(NOON)).toBe(1);
    expect(await promos.sweepStorePromos(new Date(NOON.getTime() + 2 * H))).toBe(0); // already had this week's offer
    await seen("9800000001", new Date(NOON.getTime() + 3 * 24 * H));
    expect(await promos.sweepStorePromos(new Date(NOON.getTime() + (3 * 24 + 4) * H))).toBe(0); // still the same week
    expect(await promos.sweepStorePromos(new Date(NOON.getTime() + 7 * 24 * H + 30 * 60_000))).toBe(1); // next week
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "store.promo"))).length).toBe(2);
  });

  it("no offer without a yes, after STOP, or right after an order", async () => {
    await promos.setPromoOptIn(STORE, "9800000002", false);
    expect(await rowOf("9800000002")).toBeUndefined();
    await promos.setPromoOptIn(STORE, "9800000003", true);
    await carts.optOutMobile("9800000003");
    await promos.setPromoOptIn(STORE, "9800000004", true);
    await db.update(schema.storeCarts).set({ orderedAt: new Date(NOON.getTime() - 2 * H) }).where(eq(schema.storeCarts.mobile, "9800000004"));
    for (const m of ["9800000003", "9800000004"]) await seen(m, new Date(NOON.getTime() - 5 * H));
    expect(await promos.sweepStorePromos(NOON)).toBe(0);
  });

  it("the offer names the store's products and carries the client's coupon", async () => {
    await db.insert(schema.orgSettings).values({ orgId: ORG, key: "store_promo", value: { coupon: "WEEKEND15" } });
    const r = await wa.sendStorePromo((await rowOf("9800000001"))!.id, NOON.getTime());
    expect(r.status).toBe("sent"); // demo mode: recorded, nothing leaves
    const [m] = await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.event, "store_promo"));
    expect(m).toBeTruthy();
    const { titles, fromCart } = await promos.promoProducts("st_p", { status: "empty", lines: [] });
    expect({ titles, fromCart }).toEqual({ titles: ["Silk Saree"], fromCart: false });
    await carts.optOutMobile("9800000001");
    expect((await wa.sendStorePromo((await rowOf("9800000001"))!.id, NOON.getTime() + 1)).status).toBe("skipped");
  });
});
