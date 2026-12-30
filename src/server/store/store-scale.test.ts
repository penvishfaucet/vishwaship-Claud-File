import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Owner 2026-12-31: many stores and many buyers at once must not slow the site down, and nobody may see a wrong price.
const client = new PGlite();
let queries = 0, down = false;
const db = drizzle(client, { schema, logger: { logQuery() { queries++; } } });
const bucket = new Map<string, Buffer>();
let driver = "s3", damage = false;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { if (down) throw new Error("database down"); return db; }, schema }));
vi.mock("@/server/auth/session", () => ({ readSession: async () => null }));
vi.mock("@/server/storage", async (orig) => ({
  ...(await orig<typeof import("@/server/storage")>()), storageDriver: () => driver,
  putBlob: async (k: string, d: Buffer) => { bucket.set(k, damage ? Buffer.from("broken") : d); },
  getBlob: async (k: string) => { const d = bucket.get(k); if (!d) throw new Error("No such file"); return d; },
}));

const { cachedStorefront, cachedSlugByHost, cachedReviews } = await import("./public-cache");
const { hotCache, touchStore } = await import("./hot-cache");
const { copyPhotosToStorage, photoKey, readPhoto } = await import("./media");
const cat = await import("./catalog");
const pkg = await import("./package");
const { defaultTheme } = await import("@/lib/store-themes");

const T = schema.storeProducts, M = schema.storeMedia;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a0b00000000049454e44ae426082", "hex");
const clear = () => { (globalThis as unknown as { __vsHot: Map<string, { entries: Map<string, unknown>; weight: number }> }).__vsHot.forEach((s) => { s.entries.clear(); s.weight = 0; }); };
const price = async () => (await cachedStorefront("shop-a"))!.products[0].pricePaise;
const setPrice = (n: number) => db.update(T).set({ pricePaise: n }).where(eq(T.id, "p1"));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const x of ["a", "b"]) {
    await db.insert(schema.orgs).values({ id: `org_${x}`, name: x, businessName: x });
    await db.insert(schema.stores).values({ id: `st_${x}`, orgId: `org_${x}`, name: `Shop ${x}`, slug: `shop-${x}`, status: "live", themeKey: "bazaar", draftTheme: defaultTheme(), publishedTheme: defaultTheme(), settings: {} } as typeof schema.stores.$inferInsert);
  }
  await db.insert(T).values({ id: "p1", storeId: "st_a", orgId: "org_a", title: "Tap", slug: "tap", pricePaise: 10000, stock: 5, status: "active", weightGrams: 500 } as typeof T.$inferInsert);
}, 120_000);
beforeEach(async () => { vi.useRealTimers(); down = false; damage = false; driver = "s3"; clear(); await setPrice(10000); });

describe("storefront copy in memory", () => {
  it("200 buyers at once cost one load, the next ones nothing", async () => {
    queries = 0; await cachedStorefront("shop-a"); const one = queries; clear(); queries = 0;
    await Promise.all(Array.from({ length: 200 }, () => cachedStorefront("shop-a")));
    expect(queries).toBe(one);
    queries = 0; await cachedStorefront("shop-a"); expect(queries).toBe(0);
  });
  it("a new price shows after 20 seconds at the latest, and at once when the merchant is working in the portal", async () => {
    const now = Date.now(); vi.useFakeTimers({ toFake: ["Date"], now });
    expect(await price()).toBe(10000); await setPrice(20000);
    vi.setSystemTime(now + 19_000); expect(await price()).toBe(10000);
    vi.setSystemTime(now + 20_001); expect(await price()).toBe(20000);
    await setPrice(30000); vi.setSystemTime(now + 23_000); touchStore("org_b"); expect(await price()).toBe(20000);
    touchStore("org_a"); expect(await price()).toBe(30000);
  });
  it("shows the last copy when the database is down, but an error when there is none", async () => {
    const now = Date.now(); vi.useFakeTimers({ toFake: ["Date"], now });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await price(); down = true; vi.setSystemTime(now + 60_000);
    expect(await price()).toBe(10000);
    await expect(cachedStorefront("shop-b")).rejects.toThrow("database down");
    vi.setSystemTime(now + 11 * 60_000); await expect(price()).rejects.toThrow("database down");
  });
  it("never mixes two stores, and does not remember 'not found'", async () => {
    const [a, b] = await Promise.all([cachedStorefront("shop-a"), cachedStorefront("shop-b")]);
    expect([a!.id, b!.id, b!.products.length]).toEqual(["st_a", "st_b", 0]);
    expect(await cachedSlugByHost("www.new.com")).toBeNull();
    await db.insert(schema.storeDomains).values({ id: "d1", storeId: "st_b", orgId: "org_b", hostname: "www.new.com", verifyToken: "x", status: "verified" } as typeof schema.storeDomains.$inferInsert);
    expect(await cachedSlugByHost("www.new.com")).toBe("shop-b");
    expect(await cachedReviews("st_a", "p1")).toEqual([]);
  });
  it("stays inside its size limit and lets the longest unused go", async () => {
    const c = hotCache<number>("t1", { ttlMs: 9e5, maxWeight: 3 }); let loads = 0;
    const get = (k: string) => c.get(k, async () => { loads++; return 1; });
    await get("a"); await get("b"); await get("c"); await get("a"); await get("d");
    expect(c.size()).toEqual({ entries: 3, weight: 3 }); loads = 0;
    await get("a"); expect(loads).toBe(0); await get("b"); expect(loads).toBe(1);
  });
});

describe("photos", () => {
  it("are copied, compared and stay the same when only the copy is left", async () => {
    const id = await cat.uploadMedia("org_a", PNG);
    driver = "disk"; expect((await copyPhotosToStorage()).copied).toBe(0); driver = "s3";
    damage = true; await expect(copyPhotosToStorage()).rejects.toThrow("not identical");
    expect((await db.select().from(M).where(eq(M.id, id)))[0].storageKey).toBeNull();
    damage = false; expect((await copyPhotosToStorage()).copied).toBe(1); expect((await copyPhotosToStorage()).copied).toBe(0);
    const [row] = await db.select().from(M).where(eq(M.id, id));
    expect(row.storageKey).toBe(photoKey(id)); expect(Buffer.from(row.data!).equals(PNG)).toBe(true);
    await db.update(M).set({ data: null }).where(eq(M.id, id)); clear();
    expect((await readPhoto(id))!.data.equals(PNG)).toBe(true);
    clear(); expect((await pkg.uploadPackageMedia("org_a", [{ name: "images/a.png", data: PNG }]))["images/a.png"]).toBe(id);
    queries = 0; await readPhoto(id); expect(queries).toBe(0);
    expect(await readPhoto("sm_doesnotexist")).toBeNull();
  });
});
