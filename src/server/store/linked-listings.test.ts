import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { defaultTheme, readSettings } from "@/lib/store-themes";
import { guessValue, linkProblem } from "@/lib/store-links";

// Linked listings (Dec 2026): separate products shown as each other's colours — on real SQL, two stores.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({ ...(await orig<object>()), cache: <T,>(f: T) => f }));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ readSession: async () => null }));
vi.mock("@/server/email/service", () => ({ sendEmail: async () => ({ status: "sent" }) }));

const cat = await import("./catalog");
const form = await import("./product-form");
const pub = await import("./public");

const A = "org_lk_a", B = "org_lk_b";
const id: Record<string, string> = {};
const input = (title: string, extra: object = {}) => cat.ProductInput.parse({ title, priceRupees: 499, stock: 5, weightGrams: 300, status: "active", images: [], ...extra });
const group = async (pid: string) => (await db.select().from(schema.storeProducts).where(eq(schema.storeProducts.id, pid)))[0].linkGroup;
const shown = async (slug: string) => { const l = (await pub.loadStorefront("shirts-a"))!.products.find((p) => p.slug === slug)?.linked; return l ? [l.option, ...l.items.map((i) => i.value)] : null; };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [o, s] of [[A, "shirts-a"], [B, "shirts-b"]]) {
    await db.insert(schema.orgs).values({ id: o, name: o, businessName: o });
    await db.insert(schema.stores).values({ id: `st_${s}`, orgId: o, name: s, slug: s, status: "live", draftTheme: defaultTheme(), publishedTheme: defaultTheme(), settings: readSettings({}), trialEndsAt: new Date(Date.now() + 10 * 86400_000) });
  }
  for (const c of ["Orange", "Black", "Yellow", "Blue"]) id[c] = (await cat.saveProduct(A, input(`${c} Shirt`, { options: ["Size"], variants: ["M", "L"].map((v) => ({ values: [v], priceRupees: 499, stock: 3 })) }))).id;
  id.other = (await cat.saveProduct(B, input("Other store shirt"))).id;
}, 60_000);

const orange = (items: Array<[string, string]>, extra: object = {}) => cat.saveProduct(A, input("Orange Shirt", { slug: "orange-shirt", linked: { option: "Colour", value: "Orange", items: items.map(([k, value]) => ({ id: id[k], value })) }, ...extra }), id.Orange);

describe("linked listings", () => {
  it("linking on one listing shows the family on all of them, in the same order", async () => {
    await orange([["Black", "Black"], ["Yellow", "Yellow"]]);
    const seen = await shown("orange-shirt");
    expect(seen).toHaveLength(4);
    expect(await shown("black-shirt")).toEqual(seen);
    expect(await shown("yellow-shirt")).toEqual(seen);
    expect(await shown("blue-shirt")).toBeNull();
  });
  it("saving again keeps the order; saving without `linked` (CSV import) keeps the link", async () => {
    const before = await shown("orange-shirt");
    const p = (await cat.getProduct(A, id.Black))!;
    const v = await form.productFormValue(A, p);
    await cat.saveProduct(A, input("Black Shirt", { slug: "black-shirt", linked: v.linked }), id.Black);
    expect(await shown("orange-shirt")).toEqual(before);
    await cat.saveProduct(A, input("Black Shirt", { slug: "black-shirt" }), id.Black);
    expect(await shown("orange-shirt")).toEqual(before);
  });
  it("hides archived colours from buyers but keeps them linked", async () => {
    await cat.archiveProduct(A, id.Yellow);
    expect(await shown("orange-shirt")).toHaveLength(3);
    expect(await group(id.Yellow)).toBe(await group(id.Orange));
    expect((await form.catalogItems(A)).map((c) => c.id)).toContain(id.Yellow);
  });
  it("a copy in another colour is linked to the whole family and starts without photos, stock or SKU", async () => {
    const p = (await cat.getProduct(A, id.Orange))!;
    const c = form.copyForNewColour(p, await form.productFormValue(A, p));
    expect(c.linked!.items).toHaveLength(3);
    expect(c.linked!.items.find((i) => i.id === id.Orange)!.value).toBe("Orange");
    expect(c).toMatchObject({ images: [], sku: "", slug: "" });
    const r = await cat.saveProduct(A, input("Green Shirt", { linked: { ...c.linked!, value: "Green" } }));
    expect(await shown("black-shirt")).toContain("Green");
    expect((await shown("black-shirt"))!.at(-1)).toBe("Green");
    id.Green = r.id;
  });
  it("unlinking one keeps the others; a family of one is dissolved", async () => {
    await orange([["Black", "Black"]]);
    expect(await group(id.Yellow)).toBeNull();
    expect(await group(id.Green)).toBeNull();
    await orange([]);
    expect(await group(id.Orange)).toBeNull();
    expect(await group(id.Black)).toBeNull();
    expect(await shown("orange-shirt")).toBeNull();
  });
  it("moving a listing to another family dissolves the pair it left", async () => {
    await cat.saveProduct(A, input("Blue Shirt", { slug: "blue-shirt", linked: { option: "Colour", value: "Blue", items: [{ id: id.Black, value: "Black" }] } }), id.Blue);
    await orange([["Black", "Black"]]);
    expect(await group(id.Blue)).toBeNull();
    expect(await group(id.Black)).toBe(await group(id.Orange));
  });
  it("refuses another store's product, missing or repeated colours, and a clash with own variants", async () => {
    await expect(orange([["other", "Black"]])).rejects.toThrow(/not found/);
    await expect(orange([["Black", ""]])).rejects.toThrow(/colour of every/);
    await expect(orange([["Black", "orange"]])).rejects.toThrow(/same colour/);
    const own = { options: ["Colour"], variants: [{ values: ["Red"], priceRupees: 499, stock: 1 }] };
    await expect(orange([["Black", "Black"]], own)).rejects.toThrow(/already has Colour/);
    await expect(cat.saveProduct(A, input("Orange Shirt", { slug: "orange-shirt", linked: { option: "Size", value: "S", items: [{ id: id.Yellow, value: "M" }] } }), id.Orange)).rejects.toThrow(/Yellow Shirt.*Size/);
    expect(await group(id.other)).toBeNull();
  });
  it("reads the colour from the title", () => {
    expect(guessValue("Rose Gold Tap 15mm", "Colour")).toBe("Rose Gold");
    expect(guessValue("Blackberry Jam", "Colour")).toBe("");
    expect(guessValue("Black Shirt", "Design")).toBe("");
    expect(linkProblem({ option: "Colour", value: "", items: [] }, [])).toBeNull();
  });
});
