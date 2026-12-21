import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { defaultTheme, readSettings } from "@/lib/store-themes";

// Store Builder upgrade (Dec 2026): variants, bulk editor / CSV, catalogue feed, funnel events — on real SQL, two stores.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ readSession: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));

const cat = await import("./catalog");
const vr = await import("./variants");
const mc = await import("./meta-catalog");
const ev = await import("./meta-events");
const feat = await import("./features");

const A = "org_up_a", B = "org_up_b";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a0b00000000049454e44ae426082", "hex");
let ring = "", img1 = "", img2 = "", imgB = "", tee = "";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  const trial = new Date(Date.now() + 10 * 86400_000);
  for (const o of [A, B]) await db.insert(schema.orgs).values({ id: o, name: o, businessName: o });
  await db.insert(schema.users).values({ id: "u_up", kind: "customer", orgId: A, name: "Owner", email: "o@up.test", mobile: "9000000071" });
  await db.insert(schema.stores).values({ id: "st_up_a", orgId: A, name: "Jewels A", slug: "jewels-a", status: "live", draftTheme: defaultTheme(), publishedTheme: defaultTheme(), settings: readSettings({}), trialEndsAt: trial });
  await db.insert(schema.stores).values({ id: "st_up_b", orgId: B, name: "Tees B", slug: "tees-b", status: "live", draftTheme: defaultTheme(), publishedTheme: defaultTheme(), settings: readSettings({}), trialEndsAt: trial });
  img1 = await cat.uploadMedia(A, PNG); img2 = await cat.uploadMedia(A, PNG); imgB = await cat.uploadMedia(B, PNG);
  ring = (await cat.saveProduct(A, cat.ProductInput.parse({
    title: "Classic Ring", priceRupees: 399, stock: 0, weightGrams: 20, status: "active", sku: "RING", images: [img1, img2], brand: "Asha",
    unitCostPaise: undefined, options: ["Colour", "Size"], optionStyles: { Colour: { style: "swatch", swatches: { Gold: "#d4af37" } } }, imageAlts: { [img1]: "Gold ring on white" },
    variants: [
      { values: ["Gold", "6"], priceRupees: 399, stock: 5, sku: "RING-G-6", images: [img2, img1], barcode: "8901234567890", lengthCm: 5, breadthCm: 5, heightCm: 3, costRupees: 120 },
      { values: ["Gold", "7"], priceRupees: 449, stock: 0, sku: "RING-G-7" },
      { values: ["Silver", "6"], priceRupees: 599, compareRupees: 799, stock: 2, sku: "RING-S-6", active: false },
    ],
  }))).id;
  tee = (await cat.saveProduct(B, cat.ProductInput.parse({ title: "Plain Tee", priceRupees: 299, stock: 0, weightGrams: 200, status: "active", images: [imgB], options: ["Size"],
    variants: [{ values: ["M"], priceRupees: 299, stock: 9, sku: "TEE-M" }] }))).id;
});

describe("advanced variants", () => {
  it("saves per-variant photos, barcode, box, cost and on/off; buyers never see switched-off ones", async () => {
    const all = await cat.productVariants(A, ring, { withInactive: true });
    expect(all).toHaveLength(3);
    const g6 = all.find((v) => v.sku === "RING-G-6")!;
    expect(g6.images).toEqual([img2, img1]);
    expect(g6.image).toBe(img2);
    expect([g6.barcode, g6.lengthMm, g6.heightMm, g6.unitCostPaise]).toEqual(["8901234567890", 50, 30, 12000]);
    expect(all.find((v) => v.sku === "RING-S-6")!.archived).toBe(true);
    expect(await cat.productVariants(A, ring)).toHaveLength(2);
    const [p] = await db.select().from(schema.storeProducts).where(eq(schema.storeProducts.id, ring));
    expect(p.pricePaise).toBe(39900); // cheapest variant on sale (the ₹599 one is off)
    expect(p.stock).toBe(5);
  });
  it("a combination removed in the editor does not come back there or in the bulk table; a switched-off one stays", async () => {
    const v = (size: string, x: object = {}) => ({ values: [size], priceRupees: 100, stock: 3, ...x });
    const base = { title: "Removed sizes", priceRupees: 100, stock: 0, weightGrams: 50, status: "active", options: ["Size"] };
    const pid = (await cat.saveProduct(B, cat.ProductInput.parse({ ...base, variants: [v("S"), v("M"), v("L", { active: false })] }))).id;
    const rows = await cat.productVariants(B, pid, { withInactive: true });
    const keep = rows.filter((r) => r.title !== "M").map((r) => v(r.title, { id: r.id, active: !r.archived }));
    await cat.saveProduct(B, cat.ProductInput.parse({ ...base, variants: keep }), pid);
    expect((await cat.productVariants(B, pid, { withInactive: true })).map((r) => r.title)).toEqual(["S", "L"]);
    expect((await vr.listVariants(B, { status: "inactive", productId: pid })).rows).toHaveLength(1);
    const all = await db.select().from(schema.storeProductVariants).where(eq(schema.storeProductVariants.productId, pid));
    expect(all).toHaveLength(3); // the removed row is kept for past orders
    await cat.archiveProduct(B, pid);
  });
  it("rejects a variant photo that belongs to another store or product", async () => {
    await expect(cat.saveProduct(A, cat.ProductInput.parse({ title: "Bad", priceRupees: 10, stock: 0, weightGrams: 10, status: "draft", images: [img1], options: ["Size"],
      variants: [{ values: ["S"], priceRupees: 10, stock: 1, images: [img2] }] }))).rejects.toThrow(/not one of this product's photos/);
    await expect(cat.saveProduct(A, cat.ProductInput.parse({ title: "Bad2", priceRupees: 10, stock: 0, weightGrams: 10, status: "draft", images: [imgB] }))).rejects.toThrow(/Image not found/);
  });
  it("storefront: variant gallery, price range, SKU, low-stock hint, option styles and alt text", async () => {
    const { loadStorefront } = await import("./public");
    const sf = (await loadStorefront("jewels-a"))!;
    const p = sf.products.find((x) => x.id === ring)!;
    expect(p.priceMaxPaise).toBe(44900);
    expect(p.variants.map((v) => v.sku).sort()).toEqual(["RING-G-6", "RING-G-7"]);
    const g6 = p.variants.find((v) => v.sku === "RING-G-6")!;
    expect(g6.images?.[0]).toContain(img2);
    expect(g6.left).toBe(5);
    expect(p.optionStyles?.Colour.style).toBe("swatch");
    expect(Object.values(p.imageAlts ?? {})).toContain("Gold ring on white");
    expect(sf.features.variants).toBe(true);
  });
});

describe("bulk variant editor", () => {
  it("previews, then applies a price change and a stock top-up (with stock history)", async () => {
    const ids = (await vr.listVariants(A, { productId: ring })).rows.map((r) => r.id);
    expect(ids).toHaveLength(2);
    const pre = await vr.bulkVariants(A, "u_up", { ids, set: { pricePercent: 10, stockAdd: 3 }, apply: false });
    expect(pre.applied).toBe(false);
    expect((await vr.listVariants(A, { productId: ring })).rows.find((r) => r.sku === "RING-G-6")!.pricePaise).toBe(39900);
    const done = await vr.bulkVariants(A, "u_up", { ids, set: { pricePercent: 10, stockAdd: 3 }, apply: true });
    expect(done.applied).toBe(true);
    const rows = (await vr.listVariants(A, { productId: ring })).rows;
    expect(rows.find((r) => r.sku === "RING-G-6")).toMatchObject({ pricePaise: 43890, stock: 8 });
    expect(rows.find((r) => r.sku === "RING-G-7")).toMatchObject({ stock: 3 });
    const moves = await db.select().from(schema.storeStockMoves).where(eq(schema.storeStockMoves.productId, ring));
    expect(moves.length).toBeGreaterThanOrEqual(2);
  });
  it("cannot touch another store's variants", async () => {
    const teeId = (await vr.listVariants(B)).rows[0].id;
    await expect(vr.bulkVariants(A, "u_up", { ids: [teeId], set: { priceRupees: 1 }, apply: true })).rejects.toThrow(/not found in your store/);
    expect((await vr.listVariants(A)).rows.some((r) => r.productId === tee)).toBe(false);
  });
  it("CSV round trip: export, change a price, preview, import; other stores' rows are refused", async () => {
    const csv = await vr.exportVariantsCsv(A);
    expect(csv.split("\n")[0]).toContain("variant_id");
    expect(csv).not.toContain("TEE-M");
    const lines = csv.trim().split(/\r?\n/);
    const head = lines[0].split(",");
    const row = lines.find((l) => l.includes("RING-G-7"))!.split(",");
    row[head.indexOf("price")] = "500";
    const edited = [lines[0], row.join(",")].join("\n");
    const pre = await vr.importVariantsCsv(A, "u_up", edited, false);
    expect(pre.applied).toBe(false);
    expect(pre.errors).toBe(0);
    await vr.importVariantsCsv(A, "u_up", edited, true);
    expect((await vr.listVariants(A, { productId: ring })).rows.find((r) => r.sku === "RING-G-7")!.pricePaise).toBe(50000);
    const teeId = (await vr.listVariants(B)).rows[0].id;
    const foreign = await vr.importVariantsCsv(A, "u_up", `${lines[0]}\n${teeId},x,x,,,,1,,,,,,,,`, false);
    expect(foreign.errors).toBeGreaterThan(0);
  });
});

describe("Meta catalogue feed", () => {
  it("one row per variant on sale, grouped, with buyer price and absolute links — never cost price", async () => {
    const items = await mc.catalogItems("st_up_a");
    const ringItems = items.filter((i) => i.item_group_id === ring);
    expect(ringItems).toHaveLength(2);
    const g6 = ringItems.find((i) => i.color === "Gold" && i.size === "6")!;
    expect(g6.gtin).toBe("8901234567890");
    expect(g6.link).toMatch(/^https?:\/\/.+\/s\/jewels-a\/products\/.+\?variant=/);
    expect(g6.image_link).toMatch(/^https?:\/\//);
    expect(g6.availability).toBe("in stock");
    expect(g6.brand).toBe("Asha");
    const csv = await mc.catalogFeedCsv("st_up_a");
    expect(csv).not.toMatch(/120\.00|12000|cost/i);
    expect(csv).not.toContain("Plain Tee");
  });
  it("switching the feature off for one store does not affect the other", async () => {
    await feat.setStoreFeature("staff_1", "st_up_b", "meta_catalog", false);
    expect((await feat.storeFeatures("st_up_b")).meta_catalog).toBe(false);
    expect((await feat.storeFeatures("st_up_a")).meta_catalog).toBe(true);
    await feat.setStoreFeature("staff_1", "st_up_b", "meta_catalog", true);
    expect((await feat.storeFeatures("st_up_b")).meta_catalog).toBe(true);
  });
});

describe("storefront events", () => {
  it("counts the funnel for every visitor but sends nothing to Meta without consent and setup", async () => {
    const e = ev.EventInput.parse({ name: "AddToCart", eventId: "evt_test_0001", value: 399, contentIds: ["x"] });
    expect((await ev.recordEvent({ id: "st_up_a", orgId: A }, e, { ip: "1.2.3.4", ua: "test" })).queued).toBe(false);
    await ev.recordEvent({ id: "st_up_a", orgId: A }, { ...e, eventId: "evt_test_0002", consent: "analytics,marketing" }, { ip: "1.2.3.4", ua: "test" });
    const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const f = await ev.funnel("st_up_a", day, day);
    expect(f.AddToCart).toBe(2);
    expect((await ev.funnel("st_up_b", day, day)).AddToCart).toBe(0);
    const sent = await db.select().from(schema.storeMetaEvents).where(and(eq(schema.storeMetaEvents.storeId, "st_up_a")));
    expect(sent).toHaveLength(0); // no Pixel / token saved for this store
  });
});
