import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { THEMES, ThemeConfig, defaultTheme, readSettings, readTheme } from "@/lib/store-themes";

// Real SQL on in-memory PGlite. The session is faked per test via `currentSession`.
const client = new PGlite();
const db = drizzle(client, { schema });
let currentSession: { orgId: string } | null = null;
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ readSession: async () => currentSession }));

const svc = await import("./service");
const cat = await import("./catalog");
const dom = await import("./domains");
const pub = await import("./public");

const A = "org_store_a", B = "org_store_b";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a0b00000000049454e44ae426082", "hex");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: A, name: "A", businessName: "Store A" }, { id: B, name: "B", businessName: "Store B" }]);
});

describe("themes", () => {
  it("every built-in theme is a valid config and falls back on bad data", () => {
    for (const t of THEMES) expect(ThemeConfig.safeParse(t.config).success).toBe(true);
    expect(readTheme({ colors: "nope" }, "minimal")).toEqual(defaultTheme("minimal"));
    expect(readSettings(null).checkout.codEnabled).toBe(true);
  });
});

describe("store lifecycle", () => {
  it("validates store links: format, reserved words, uniqueness", async () => {
    expect(await svc.slugProblem("ab")).toMatch(/3-40/);
    expect(await svc.slugProblem("demo")).toMatch(/reserved/);
    expect(await svc.slugProblem("-bad-")).toBeTruthy();
    const r = await svc.createStore(A, { name: "Asha Crafts", slug: "asha-crafts" });
    expect(r.ok).toBe(true);
    expect(await svc.slugProblem("asha-crafts")).toMatch(/taken/);
    expect((await svc.createStore(B, { name: "Copy", slug: "asha-crafts" })).ok).toBe(false);
    expect((await svc.createStore(A, { name: "Second", slug: "second-one" })).ok).toBe(false); // one store per org
    expect((await svc.createStore(B, { name: "Bina Store", slug: "bina-store" })).ok).toBe(true);
  });

  it("draft store shows buyers \"opening soon\" (not a 404); owner preview works only for the same org", async () => {
    const pubView = (sf: Awaited<ReturnType<typeof pub.loadStorefront>>) => ({ unavailable: sf?.unavailable, comingSoon: sf?.comingSoon, preview: sf?.preview, indexable: sf?.indexable });
    expect(pubView(await pub.loadStorefront("asha-crafts"))).toEqual({ unavailable: true, comingSoon: true, preview: false, indexable: false });
    currentSession = { orgId: B };
    expect(pubView(await pub.loadStorefront("asha-crafts", { preview: true }))).toEqual({ unavailable: true, comingSoon: true, preview: false, indexable: false });
    currentSession = { orgId: A };
    const sf = await pub.loadStorefront("asha-crafts", { preview: true });
    expect(sf?.preview).toBe(true);
    expect(sf?.indexable).toBe(false);
    expect(sf?.unavailable).toBe(false);
    currentSession = null;
  });

  it("catalog is isolated per org (ids from another org are rejected)", async () => {
    const img = await cat.uploadMedia(A, PNG);
    await expect(cat.uploadMedia(A, Buffer.from("GIF89a-not-allowed"))).rejects.toThrow(/PNG, JPG or WebP/);
    const catId = await cat.addCategory(A, "Sarees");
    const base = cat.ProductInput.parse({ title: "Silk Saree", description: "Pure silk", priceRupees: 1499, compareRupees: 1999, categoryId: catId, images: [img], stock: 3, weightGrams: 600, status: "active", featured: true });
    const p = await cat.saveProduct(A, base);
    expect(p.slug).toBe("silk-saree");
    expect((await cat.saveProduct(A, base)).slug).toBe("silk-saree-2");
    // org B cannot use A's image, category or product
    await expect(cat.saveProduct(B, { ...base, categoryId: null })).rejects.toThrow(/Image not found/);
    await expect(cat.saveProduct(B, { ...base, images: [] })).rejects.toThrow(/Category not found/);
    await expect(cat.saveProduct(B, { ...base, images: [], categoryId: null }, p.id)).rejects.toThrow(/Product not found/);
    expect(await cat.getProduct(B, p.id)).toBeNull();
    await expect(cat.saveProduct(A, { ...base, compareRupees: 100 })).rejects.toThrow(/Compare-at/);
    // theme draft cannot reference another store's image
    expect((await svc.saveDraftTheme(B, "bazaar", { ...defaultTheme(), logo: img }).catch((e: Error) => ({ ok: false, message: e.message }))).ok).toBe(false);
  });

  it("publish needs the launch checklist, keeps versions, and restore copies into the draft", async () => {
    const blocked = await svc.publishStore(A, "u1");
    expect(blocked.ok).toBe(false);
    const [w] = await db.insert(schema.warehouses).values({ id: "wh_a", orgId: A, label: "Main", contactName: "A", mobile: "9999999999", line1: "x", pincode: "110001", city: "Delhi", state: "Delhi" }).returning();
    expect((await svc.saveSettings(B, { checkout: { ...readSettings({}).checkout, warehouseId: w.id } })).ok).toBe(false); // B can't use A's warehouse
    await svc.saveSettings(A, { contact: { email: "a@example.com", phone: "", whatsapp: "", address: "" }, policies: { shipping: "s", refund: "r", privacy: "p", terms: "t" }, checkout: { ...readSettings({}).checkout, warehouseId: w.id } });
    const v1 = await svc.publishStore(A, "u1");
    expect(v1).toMatchObject({ ok: true, version: 1 });
    const live = await pub.loadStorefront("asha-crafts");
    expect(live?.indexable).toBe(true);
    expect(live?.products.map((x) => x.slug)).toContain("silk-saree");
    // "Frequently bought together": only this store's products; shown on the product and in the cart data
    const prods = await cat.listProducts(A, { limit: 2000 });
    const [one, two] = [prods.find((x) => x.slug === "silk-saree")!, prods.find((x) => x.slug === "silk-saree-2")!];
    const input = cat.ProductInput.parse({ title: one.title, priceRupees: 1499, compareRupees: 1999, categoryId: one.categoryId, images: one.images, stock: 3, weightGrams: 600, status: "active", addonIds: [two.id] });
    await expect(cat.saveProduct(B, { ...input, images: [], categoryId: null, addonIds: [two.id] })).rejects.toThrow();
    await expect(cat.saveProduct(A, { ...input, addonIds: ["sp_not_in_this_store"] }, one.id)).rejects.toThrow(/add-on product was not found/);
    await cat.saveProduct(A, { ...input, addonIds: [two.id, one.id] }, one.id); // itself is dropped
    const sf2 = (await pub.loadStorefront("asha-crafts"))!;
    expect(sf2.products.find((x) => x.id === one.id)?.addons).toEqual([two.id]);
    expect(pub.recData(sf2).recs[one.id]).toEqual([two.id]);
    expect(pub.recData(sf2).pool.map((x) => x.id)).toContain(two.id);
    expect(pub.bestSellers(sf2.products, 8).length).toBeGreaterThan(0);
    // saving without addonIds keeps them
    await cat.saveProduct(A, { ...input, addonIds: undefined }, one.id);
    expect((await pub.loadStorefront("asha-crafts"))!.products.find((x) => x.id === one.id)?.addons).toEqual([two.id]);
    // attributes + details + variant photo must be one of the product's photos
    await cat.saveProduct(A, { ...input, attributes: [{ name: "Finish", value: "Chrome" }], details: { highlights: "Brass body", specs: [{ label: "Body", value: "Brass" }], usage: "", inBox: "1 tap", care: "", warranty: "5 years" } }, one.id);
    const sf3 = (await pub.loadStorefront("asha-crafts"))!.products.find((x) => x.id === one.id)!;
    expect(sf3.attributes).toEqual([{ name: "Finish", value: "Chrome" }]);
    expect(sf3.details).toMatchObject({ highlights: "Brass body", inBox: "1 tap", warranty: "5 years" });
    const other = await cat.uploadMedia(A, PNG);
    const withVar = cat.ProductInput.parse({ ...input, options: ["Size"], variants: [{ values: ["S"], priceRupees: 100, stock: 1, image: other }] });
    await expect(cat.saveProduct(A, withVar, one.id)).rejects.toThrow(/not one of this product/);
    await cat.saveProduct(A, { ...withVar, variants: [{ ...withVar.variants[0], image: (one.images as string[])[0] ?? null }] }, one.id);
    expect((await pub.loadStorefront("asha-crafts"))!.products.find((x) => x.id === one.id)!.variants[0].image).toMatch(/store-media/);
    // change draft colour, publish v2, restore v1 into draft
    await svc.saveDraftTheme(A, "bazaar", { ...defaultTheme(), colors: { ...defaultTheme().colors, primary: "#000000" } });
    expect((await pub.loadStorefront("asha-crafts"))?.theme.colors.primary).toBe(defaultTheme().colors.primary); // live unchanged until publish
    expect((await svc.publishStore(A, "u1")).ok).toBe(true);
    const versions = await svc.themeVersions(A);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect((await svc.restoreVersion(B, versions[1].id)).ok).toBe(false);
    expect((await svc.restoreVersion(A, versions[1].id)).ok).toBe(true);
    const [s] = await db.select().from(schema.stores).where(eq(schema.stores.orgId, A));
    expect((s.draftTheme as ThemeConfig).colors.primary).toBe(defaultTheme().colors.primary);
  });
});

describe("custom domains", () => {
  it("normalises, rejects platform hosts, keeps hostnames unique across stores", async () => {
    expect(dom.normaliseHost("HTTPS://Shop.Example.com/path")).toBe("shop.example.com");
    expect(dom.isApex("example.com")).toBe(true);
    expect(dom.isApex("shop.example.com")).toBe(false);
    expect(dom.isApex("brand.co.in")).toBe(true);
    expect((await dom.addDomain(A, "x.vishwaship.in")).ok).toBe(false);
    expect((await dom.addDomain(A, "not a domain")).ok).toBe(false);
    const r = await dom.addDomain(A, "shop.asha.example");
    expect(r.ok).toBe(true);
    expect((await dom.addDomain(B, "SHOP.asha.example")).ok).toBe(false);
  });

  it("verifies by TXT record, needs routing record, and never claims SSL", async () => {
    const [d] = await dom.listDomains(A);
    const fake = (txt: string[][], cname: string[]) => ({ txt: async () => txt, cname: async () => cname, a: async () => [] as string[] });
    expect((await dom.verifyDomain(B, d.id, fake([], []))).ok).toBe(false); // other org
    let r = await dom.verifyDomain(A, d.id, fake([["wrong"]], []));
    expect(r).toMatchObject({ ok: true, owned: false });
    expect((await dom.setPrimary(A, d.id)).ok).toBe(false); // must be verified first
    r = await dom.verifyDomain(A, d.id, fake([[dom.TXT_VALUE(d.verifyToken)]], ["stores.vishwaship.in."]));
    expect(r).toMatchObject({ owned: true, pointed: true });
    const [after] = await dom.listDomains(A);
    expect(after.status).toBe("verified");
    expect(after.sslStatus).toBe("pending_setup");
    expect(await dom.storeByHost("shop.asha.example")).toBeTruthy();
    expect((await dom.disconnectDomain(B, d.id)).ok).toBe(false);
    expect((await dom.disconnectDomain(A, d.id)).ok).toBe(true);
    expect(await dom.storeByHost("shop.asha.example")).toBeNull();
  });
});

describe("custom domains — any provider", () => {
  const fake = (txt: Record<string, string[][]>, cname: Record<string, string[]>, a: Record<string, string[]>) => ({
    txt: async (n: string) => { if (!txt[n]) throw new Error("ENODATA"); return txt[n]; },
    cname: async (n: string) => { if (!cname[n]) throw new Error("ENODATA"); return cname[n]; },
    a: async (n: string) => { if (!a[n]) throw new Error("ENODATA"); return a[n]; },
  });

  it("knows the bought domain and what to type in the provider's Host box", () => {
    expect(dom.registrable("www.brand.com")).toBe("brand.com");
    expect(dom.registrable("shop.brand.com.in")).toBe("brand.com.in");
    expect(dom.isApex("brand.com.in")).toBe(true);
    expect(dom.isApex("brand.in")).toBe(true);
    expect(dom.isApex("www.brand.co.in")).toBe(false);
    expect(dom.hostField("brand.com", "brand.com")).toBe("@");
    expect(dom.hostField("_vishwaship-verify.www.brand.com", "brand.com")).toBe("_vishwaship-verify.www");
    expect(dom.normaliseHost(" https://WWW.Brand.com/shop?x=1 ")).toBe("www.brand.com");
    const recs = dom.dnsRecords({ hostname: "www.brand.com", verifyToken: "tok" });
    expect(recs.map((r) => [r.type, r.host])).toEqual([["TXT", "_vishwaship-verify.www"], ["CNAME", "www"], ["Forwarding", "@"]]);
  });

  it("a bare domain without an edge IP is connected as www (works at GoDaddy, Hostinger, …)", async () => {
    const r = await dom.addDomain(A, "https://asha-brand.in/");
    expect(r).toMatchObject({ ok: true, hostname: "www.asha-brand.in" });
    expect((await dom.addDomain(B, "asha-brand.in")).ok).toBe(false); // the pair belongs to A
    const [d] = (await dom.listDomains(A)).filter((x) => x.hostname === "www.asha-brand.in");
    const ok = await dom.verifyDomain(A, d.id, fake({ [dom.TXT_NAME(d.hostname)]: [[dom.TXT_VALUE(d.verifyToken)]] }, { [d.hostname]: ["Stores.Vishwaship.in."] }, {}));
    expect(ok).toMatchObject({ ok: true, owned: true, pointed: true });
    // both www and the bare domain reach the store
    expect(await dom.storeByHost("www.asha-brand.in")).toBeTruthy();
    expect(await dom.storeByHost("asha-brand.in")).toBeTruthy();
    expect((await dom.disconnectDomain(A, d.id)).ok).toBe(true);
  });

  it("accepts TXT on the domain itself and Cloudflare-proxied / flattened pointing; names an old record", async () => {
    const d = { hostname: "shop.brand.com", verifyToken: "abc" };
    const edgeIps = { [dom.CNAME_TARGET()]: ["104.16.1.1", "104.16.2.2"] };
    let r = await dom.checkDns(d, fake({ "shop.brand.com": [["vishwaship-verify=abc"]] }, {}, { ...edgeIps, "shop.brand.com": ["104.16.2.2"] }));
    expect(r).toMatchObject({ owned: true, pointed: true });
    r = await dom.checkDns(d, fake({ "shop.brand.com": [["vishwaship-verify=abc"]] }, {}, { ...edgeIps, "shop.brand.com": ["160.153.0.10"] }));
    expect(r.pointed).toBe(false);
    expect(r.message).toContain("160.153.0.10");
    expect(r.message).toContain("Host shop");
    r = await dom.checkDns(d, fake({}, {}, {}));
    expect(r.owned).toBe(false);
    expect(r.message).toContain("_vishwaship-verify.shop");
  });

  it("maps the SSL edge's certificate status", async () => {
    const { mapSsl } = await import("./edge");
    expect(mapSsl({ id: "1", hostname: "x", status: "active", ssl: { status: "active" } }).ssl).toBe("active");
    expect(mapSsl({ id: "1", hostname: "x", status: "pending", ssl: { status: "pending_validation" } }).ssl).toBe("pending");
    expect(mapSsl({ id: "1", hostname: "x", ssl: { status: "validation_timed_out" } }).ssl).toBe("failed");
  });

  it("sweep re-checks unfinished domains without the merchant pressing Check", async () => {
    const r = await dom.addDomain(A, "shop.sweep-brand.com");
    expect(r.ok).toBe(true);
    const [d] = (await dom.listDomains(A)).filter((x) => x.hostname === "shop.sweep-brand.com");
    const out = await dom.sweepPendingDomains(fake({ [dom.TXT_NAME(d.hostname)]: [[dom.TXT_VALUE(d.verifyToken)]] }, { [d.hostname]: [dom.CNAME_TARGET()] }, {}));
    expect(out.checked).toBeGreaterThan(0);
    const [after] = (await dom.listDomains(A)).filter((x) => x.hostname === "shop.sweep-brand.com");
    expect(after.status).toBe("verified");
    expect(after.lastCheckMessage).toContain("DNS is correct");
  });

  it("an old bare-domain row (added before the www setup) is moved to www so the merchant gets addable records", async () => {
    expect((await dom.addDomain(A, "shop.old-apex-seed.com")).ok).toBe(true);
    const [seed] = (await dom.listDomains(A)).filter((x) => x.hostname === "shop.old-apex-seed.com");
    await db.update(schema.storeDomains).set({ hostname: "old-apex-brand.com" }).where(eq(schema.storeDomains.id, seed.id));
    const rows = await dom.listDomains(A);
    const d = rows.find((x) => x.id === seed.id)!;
    expect(d.hostname).toBe("www.old-apex-brand.com");
    expect(dom.dnsRecords(d).map((r) => [r.type, r.host, r.value])).toEqual([
      ["TXT", "_vishwaship-verify.www", dom.TXT_VALUE(d.verifyToken)],
      ["CNAME", "www", dom.CNAME_TARGET()],
      ["Forwarding", "@", "https://www.old-apex-brand.com"],
    ]);
    expect(await dom.storeByHost("old-apex-brand.com")).toBeNull(); // not live until the records are in
  });

  it("a domain that does not point here is never shown as live (old rows marked active)", async () => {
    expect((await dom.addDomain(A, "shop.parked-brand.com")).ok).toBe(true);
    const [d] = (await dom.listDomains(A)).filter((x) => x.hostname === "shop.parked-brand.com");
    await db.update(schema.storeDomains).set({ status: "verified", sslStatus: "active" }).where(eq(schema.storeDomains.id, d.id));
    const r = await dom.verifyDomain(A, d.id, fake({ [dom.TXT_NAME(d.hostname)]: [[dom.TXT_VALUE(d.verifyToken)]] }, {}, { [d.hostname]: ["2.57.91.91"] }));
    expect(r).toMatchObject({ ok: true, owned: true, pointed: false, live: false, sslStatus: "pending_setup" });
    const [after] = (await dom.listDomains(A)).filter((x) => x.hostname === "shop.parked-brand.com");
    expect(after.sslStatus).toBe("pending_setup");
  });
});

