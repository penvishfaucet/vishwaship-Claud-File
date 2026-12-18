import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
const audits: Array<{ action: string }> = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async (e: { action: string }) => { audits.push(e); } }));
const L = await import("./price-lists");
const Q = await import("@/server/quotes/service");
const R = await import("./rules");
const C2 = await import("@/server/couriers");

const A = "o_a", B = "o_b", C = "o_c";
const pct = (m: Record<string, number>, over: Record<string, number> = {}) => ({ ...m, ...over });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([A, B, C].map((id) => ({ id, name: id, businessName: id, kycStatus: "approved" as const })));
});

describe("price lists (owner 2026-12-11)", () => {
  it("the first visit creates the \"Current default\" list from today's defaults (Velocity 15%, +10% uplift in code) — no price changes", async () => {
    const [d, ...rest] = await L.priceLists();
    expect(rest).toHaveLength(0);
    expect(d).toMatchObject({ name: "Current default", isDefault: true });
    expect(await Q.effectiveMarkup("velocity", "B2C", null)).toMatchObject({ bps: 1500, source: "provider_default" });
    expect(d.margins).toMatchObject({ "*": 1000, velocity: 1500, "shipmozo:B2C": 1000 });
    expect(Object.keys(d.margins)).toHaveLength(L.LIST_KEYS.length);
  });

  it("rejects a negative or over-500% margin and a missing courier", async () => {
    const d = await L.defaultPriceList();
    await expect(L.createPriceList("Bad", pct(d.margins, { velocity: -100 }), "u")).rejects.toThrow(/0% and 500%/);
    await expect(L.createPriceList("Bad", pct(d.margins, { velocity: 50_001 }), "u")).rejects.toThrow();
    const { velocity: _v, ...missing } = d.margins;
    await expect(L.createPriceList("Bad", missing, "u")).rejects.toThrow();
  });

  it("a partner added after a list was saved shows the list's \"all other couriers\" %, not 0%, and can be set on its own", async () => {
    const d = await L.defaultPriceList();
    const { quickpost: _q, ...old } = pct(d.margins, { "*": 900 });
    await db.insert(schema.priceLists).values({ id: "pl_old", name: "Old list", margins: old, createdBy: "u" });
    const l = (await L.priceLists()).find((x) => x.id === "pl_old")!;
    expect(l.margins.quickpost).toBe(900);
    await L.activatePriceList(A, "pl_old", "u");
    await L.savePriceList("pl_old", "Old list", pct(l.margins, { quickpost: 1500 }), "u");
    expect(await Q.effectiveMarkup("quickpost", "B2C", A)).toMatchObject({ bps: 1500, source: "customer_override" });
    expect(await Q.effectiveMarkup("ekart", "B2C", A)).toMatchObject({ bps: old.ekart });
    await L.deletePriceList("pl_old", "u");
  });

  it("activating a list on one account gives that account its margins; others stay on the default", async () => {
    const d = await L.defaultPriceList();
    const gold = await L.createPriceList("Gold", pct(d.margins, { velocity: 1200, "*": 800 }), "u");
    await L.activatePriceList(A, gold, "u");
    expect(await Q.effectiveMarkup("velocity", "B2C", A)).toMatchObject({ bps: 1200, source: "customer_override" });
    expect(await Q.effectiveMarkup("some_new_courier", "B2C", A)).toMatchObject({ bps: 800 }); // all other couriers
    expect(await Q.effectiveMarkup("velocity", "B2C", B)).toMatchObject({ bps: 1500, source: "provider_default" });
    expect((await L.accountPriceList(A))?.name).toBe("Gold");
    expect((await L.accountPriceList(B))?.isDefault).toBe(true);
    expect(audits.some((a) => a.action === "price_list.activated")).toBe(true);
  });

  it("editing a list flows to its accounts, but never over margins changed by hand", async () => {
    const gold = (await L.priceLists()).find((l) => l.name === "Gold")!;
    await L.activatePriceList(C, gold.id, "u");
    await R.saveClientMargins(C, [{ key: "velocity", bps: 1500 }], "u"); // hand edit on C
    const r = await L.savePriceList(gold.id, "Gold", pct(gold.margins, { velocity: 1100 }), "u");
    expect(r).toEqual({ updated: 1, kept: 1 });
    expect(await Q.effectiveMarkup("velocity", "B2C", A)).toMatchObject({ bps: 1100 });
    expect(await Q.effectiveMarkup("velocity", "B2C", C)).toMatchObject({ bps: 1500 });
    expect(await L.accountPriceList(C)).toBeNull(); // own margins now
  });

  it("the default list's % can be edited: customers on the default get the new rate, others keep theirs", async () => {
    const d = await L.defaultPriceList();
    await L.savePriceList(d.id, "Current default", d.margins, "u"); // the name alone may be saved
    const r = await L.savePriceList(d.id, d.name, pct(d.margins, { velocity: 1600 }), "u");
    expect(r.updated).toBeGreaterThanOrEqual(1); // B follows the defaults
    expect(await Q.effectiveMarkup("velocity", "B2C", null)).toMatchObject({ bps: 1600 });
    expect(await Q.effectiveMarkup("velocity", "B2C", B)).toMatchObject({ bps: 1600, source: "provider_default" });
    expect(await Q.effectiveMarkup("velocity", "B2C", A)).toMatchObject({ bps: 1100 }); // Gold account unchanged
    expect((await L.defaultPriceList()).margins.velocity).toBe(1600);
    await L.savePriceList(d.id, d.name, d.margins, "u"); // back, so the next tests start from the same defaults
    expect(await Q.effectiveMarkup("velocity", "B2C", B)).toMatchObject({ bps: 1500, source: "provider_default" });
  });

  it("Make default: new customers and the calculators/booking/PDF get the new list; existing accounts keep their rates", async () => {
    const d = await L.defaultPriceList();
    const special = await L.createPriceList("Special", pct(d.margins, { velocity: 2000, "*": 1500, "shipmozo:B2C": 1300 }), "u");
    expect(await Q.effectiveMarkup("velocity", "B2C", null)).toMatchObject({ bps: 1500 }); // created only: no change
    const r = await L.setDefaultPriceList(special, "u");
    expect(r?.pinned).toBe(1); // B was on the defaults (A on Gold, C hand-set)
    expect(await Q.effectiveMarkup("velocity", "B2C", null)).toMatchObject({ bps: 2000, source: "provider_default" });
    expect(await Q.effectiveMarkup("shipmozo", "B2C", B)).toMatchObject({ bps: d.margins["shipmozo:B2C"], source: "customer_override" }); // kept
    expect(await Q.effectiveMarkup("velocity", "B2C", B)).toMatchObject({ bps: 1500 });
    expect((await L.accountPriceList(B))?.name).toBe("Current default");
    await db.insert(schema.orgs).values({ id: "o_new", name: "n", businessName: "New", kycStatus: "approved" });
    expect(await Q.effectiveMarkup("shipmozo", "B2C", "o_new")).toMatchObject({ bps: 1300, source: "provider_default" }); // new customer
    expect(await Q.effectiveMarkup("delhivery_b2c", "B2C", null)).toMatchObject({ bps: d.margins.delhivery_b2c });
    expect(await Q.effectiveMarkup("some_new_courier", "B2C", null)).toMatchObject({ bps: 1500 }); // all other couriers = global
    expect(await Q.effectiveMarkup("velocity", "B2C", A)).toMatchObject({ bps: 1100 }); // Gold account unchanged
    const lists = await L.priceLists();
    expect(lists.filter((l) => l.isDefault).map((l) => l.name)).toEqual(["Special"]);
  });

  it("the default list cannot be deleted; deleting another keeps its accounts' margins", async () => {
    const lists = await L.priceLists();
    const def = lists.find((l) => l.isDefault)!, gold = lists.find((l) => l.name === "Gold")!;
    await expect(L.deletePriceList(def.id, "u")).rejects.toThrow(/cannot be deleted/);
    await L.deletePriceList(gold.id, "u");
    expect((await L.priceLists()).some((l) => l.id === gold.id)).toBe(false);
    expect(await Q.effectiveMarkup("velocity", "B2C", A)).toMatchObject({ bps: 1100, source: "customer_override" });
  });

  it("activating the default list clears the account's own margins; a default edited directly writes back into the list", async () => {
    const def = await L.defaultPriceList();
    await L.activatePriceList(A, def.id, "u");
    expect(await Q.effectiveMarkup("velocity", "B2C", A)).toMatchObject({ bps: 2000, source: "provider_default" });
    await R.setMarkup("velocity:B2C", null, 1900, "u");
    await L.syncDefaultListFromRules("u");
    expect((await L.defaultPriceList()).margins.velocity).toBe(1900);
  });
});

describe("Flat rate plans (owner 2026-12-13)", () => {
  it("a Flat plan is a list of kind flat; it can never be the default", async () => {
    const d = await L.defaultPriceList();
    const id = await L.createPriceList("Flat Gold", pct(d.margins, { velocity: 1300 }), "u", "flat");
    const fl = (await L.priceLists()).find((l) => l.id === id)!;
    expect(fl).toMatchObject({ kind: "flat", isDefault: false });
    expect(d.kind).toBe("zone");
    await expect(L.setDefaultPriceList(id, "u")).rejects.toThrow(/cannot be the default/);
  });

  it("activating it gives the account its margins and the Flat plan on the default zone mix (as on its PDF); Forward + RTO goes off", async () => {
    const fl = (await L.priceLists()).find((l) => l.name === "Flat Gold")!;
    await C2.saveOrgSetting(B, "rto_cover", { enabled: true, coverBps: 2000, marginBps: 500 }, "u");
    const r = await L.activatePriceList(B, fl.id, "u");
    expect(r.kind).toBe("flat");
    expect(await Q.effectiveMarkup("velocity", "B2C", B)).toMatchObject({ bps: 1300, source: "customer_override" });
    expect(await C2.orgSetting(B, "flat_plan")).toMatchObject({ enabled: true, listId: fl.id, mix: "default" });
    expect(await C2.orgSetting(B, "rto_cover")).toMatchObject({ enabled: false });
    expect((await L.accountPriceList(B))?.id).toBe(fl.id);
  });

  it("a zone-wise list afterwards switches that Flat plan off; a Flat plan set by hand is left alone", async () => {
    const d = await L.defaultPriceList();
    await L.activatePriceList(B, d.id, "u");
    expect(await C2.orgSetting(B, "flat_plan")).toMatchObject({ enabled: false });
    await C2.saveOrgSetting(C, "flat_plan", { enabled: true }, "u"); // Rate Studio, by hand
    await L.activatePriceList(C, d.id, "u");
    expect(await C2.orgSetting(C, "flat_plan")).toMatchObject({ enabled: true });
  });
});
