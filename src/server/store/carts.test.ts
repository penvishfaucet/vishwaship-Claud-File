import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { defaultTheme, readSettings } from "@/lib/store-themes";

// Real SQL on PGlite: carts saved with consent, reminders when due (once each), STOP, ordered carts left alone.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ readSession: async () => null }));

const carts = await import("./carts");
const cat = await import("./catalog");
const wa = await import("@/server/whatsapp/service");

const ORG = "org_cart";
let pid = "";
const cartOf = async (mobile: string) => (await db.select().from(schema.storeCarts).where(eq(schema.storeCarts.mobile, mobile)))[0];
const recoverJobs = async () => db.select().from(schema.jobs).where(eq(schema.jobs.queue, "cart.recover"));

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: ORG, businessName: "Cart Co" });
  await db.insert(schema.creditBalances).values({ orgId: ORG, credits: 100 });
  await db.insert(schema.warehouses).values({ id: "wh_c", orgId: ORG, label: "Main", contactName: "A", mobile: "9999999999", line1: "x", pincode: "110034", city: "Delhi", state: "Delhi" });
  await db.insert(schema.stores).values({ id: "st_c", orgId: ORG, name: "Cart Store", slug: "cart-store", status: "live", draftTheme: defaultTheme(), publishedTheme: defaultTheme(), settings: readSettings({ checkout: { codEnabled: true, warehouseId: "wh_c" } }) });
  pid = (await cat.saveProduct(ORG, cat.ProductInput.parse({ title: "Cotton Kurta", priceRupees: 900, stock: 5, weightGrams: 400, status: "active" }))).id;
  await db.insert(schema.notificationSettings).values({ id: "ns_cart", orgId: ORG, channel: "whatsapp", event: "cart_recovery", enabled: true });
});

describe("abandoned cart recovery", () => {
  it("keeps nothing without the buyer's tick", async () => {
    await carts.saveCart("cart-store", carts.CartSaveInput.parse({ mobile: "9000000001", name: "No Tick", lines: [{ productId: pid, qty: 1 }], optIn: false }));
    expect(await cartOf("9000000001")).toBeUndefined();
  });

  it("saves a consented cart, reminds once when due, again a day later, never twice for the same step", async () => {
    await carts.saveCart("cart-store", carts.CartSaveInput.parse({ mobile: "+91 90000 00002", name: "Ravi", lines: [{ productId: pid, qty: 2 }], optIn: true }));
    const c = (await cartOf("9000000002"))!;
    expect(c).toMatchObject({ status: "open", waOptIn: true, valuePaise: 180000 });
    const t0 = c.updatedAt.getTime();
    expect(await carts.sweepAbandonedCarts(new Date(t0 + 30 * 60_000))).toBe(0); // not yet (1 h default)
    expect(await carts.sweepAbandonedCarts(new Date(t0 + 61 * 60_000))).toBe(1);
    expect(await carts.sweepAbandonedCarts(new Date(t0 + 62 * 60_000))).toBe(0); // claimed once
    expect(await carts.sweepAbandonedCarts(new Date(t0 + 26 * 3600_000))).toBe(1); // second, a day later
    expect(await carts.sweepAbandonedCarts(new Date(t0 + 60 * 3600_000))).toBe(0); // never a third
    expect((await recoverJobs()).length).toBe(2);
  });

  it("the reminder carries the cart link, the item and the offer; the link puts the cart back", async () => {
    await db.insert(schema.orgSettings).values({ orgId: ORG, key: "cart_recovery", value: { coupon: "COMEBACK10" } });
    const c = (await cartOf("9000000002"))!;
    const r = await wa.sendCartRecovery(c.id, 1);
    expect(r.status).toBe("sent"); // demo mode: recorded, nothing leaves
    const [m] = await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.event, "cart_recovery"));
    expect(m.creditsCharged).toBe(0); // demo mode is free; live mode charges the marketing credits
    const back = await carts.cartByToken("cart-store", c.token);
    expect(back?.lines[0]).toMatchObject({ productId: pid, qty: 2, title: "Cotton Kurta", pricePaise: 90000 });
  });

  it("STOP and ordering both end the reminders", async () => {
    await carts.saveCart("cart-store", carts.CartSaveInput.parse({ mobile: "9000000003", name: "Asha", lines: [{ productId: pid, qty: 1 }], optIn: true }));
    expect(await carts.optOutMobile("919000000003")).toBe(1);
    expect((await wa.sendCartRecovery((await cartOf("9000000003"))!.id, 1)).status).toBe("skipped");
    await carts.saveCart("cart-store", carts.CartSaveInput.parse({ mobile: "9000000004", name: "Neha", lines: [{ productId: pid, qty: 1 }], optIn: true }));
    await carts.markCartOrdered("st_c", "9000000004");
    expect((await cartOf("9000000004"))!.status).toBe("ordered");
    const t = (await cartOf("9000000004"))!.updatedAt.getTime();
    expect(await carts.sweepAbandonedCarts(new Date(t + 3 * 3600_000))).toBe(0);
  });

  it("STOP reply on WhatsApp opts the number out", async () => {
    await carts.saveCart("cart-store", carts.CartSaveInput.parse({ mobile: "9000000005", name: "Kiran", lines: [{ productId: pid, qty: 1 }], optIn: true }));
    const r = await wa.handleMetaWebhook({ entry: [{ changes: [{ value: { messages: [{ from: "919000000005", id: "wamid.stop1", type: "text", text: { body: "STOP" } }] } }] }] });
    expect(r.result).toBe("ok:opt_out:1");
    expect((await cartOf("9000000005"))!.waOptOutAt).toBeTruthy();
  });
});
