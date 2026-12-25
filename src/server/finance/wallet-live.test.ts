import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite(), db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/weight/quickpost-sync", () => ({ quickpostSyncStatus: async () => null }));
let logins = 0;
vi.mock("@/server/weight/shipmozo-panel", () => ({ PANEL_BASE: "https://panel.test", panelSession: async (_f: unknown, a: string) => { logins++; return { token: `${a}-${logins}` }; } }));
let qp: Record<string, unknown> = {};
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });
const qfetch = async (url: string) => json(url.endsWith("/generateToken") ? { data: { token: "t" } } : url.endsWith("/user/getUserDetails") ? { user: { _id: "me" } } : url.endsWith("/recharge/wallets") ? qp : {});
vi.mock("@/server/providers/registry", () => ({ providerContext: async () => ({ accountId: "qp", mode: "live", config: {}, secrets: { email: "a@b.in", password: "p" }, fetch: qfetch }) }));
let bal: Record<string, unknown> = {}, refuse = 0, asked = 0;
const f = (async (url: string) => { asked++; if (refuse-- > 0) return json({ message: "Unauthenticated" }, 401); const a = new URL(url).searchParams.get("auth_key")!.replace(/-\d+$/, ""); return json({ result: "1", data: [{ wallet_balance: bal[a], credit_balance: 0 }] }); }) as unknown as typeof fetch;

const { refreshLive, liveStamp, _resetLive } = await import("./wallet-live");
const { courierWallets } = await import("./center/balances");
const { accountsWithoutWallet, recordReading, walletsOverview } = await import("./partner-wallets");
const { _resetQuickPost } = await import("@/server/providers/quickpost");
const fund = async (label: string) => (await courierWallets("2099-01-01")).wallets.find((w) => w.wallet.label === label)!;
const alerts = async () => (await db.select().from(schema.staffAlerts)).map((a) => a.kind);
let n = 0;
async function book(account: string, costPaise: number) {
  const id = `s${++n}`;
  await db.insert(schema.quotes).values({ id: `q${id}`, orgId: "o", provider: "x", carrierCode: "x", serviceName: "x", mode: "B2C", request: {}, priced: {}, totalPaise: 1, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: `o${id}`, orgId: "o", orderNumber: id, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, consignee: {} });
  await db.insert(schema.shipments).values({ id, orgId: "o", orderId: `o${id}`, providerAccountId: account, provider: "x", carrierCode: "x", carrierName: "C", serviceName: "x", bookingStatus: "confirmed", status: "booked", awb: `AWB${id}0000`, idempotencyKey: id, quoteId: `q${id}`, chargeableWeightGrams: 500, costPaise, sellPaise: costPaise, freightPayer: "sender" } as typeof schema.shipments.$inferInsert);
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "o", name: "o", businessName: "Shop" });
  await db.delete(schema.providerAccounts);
  for (const [id, adapter] of [["m1", "shipmozo"], ["m2", "shipmozo"], ["p1", "shipmozo_plus"], ["p2", "shipmozo_plus"], ["qp", "quickpost"], ["qc", "quickpost_b2b"], ["ve", "velocity"], ["dl", "delhivery_b2c"]])
    await db.insert(schema.providerAccounts).values({ id, adapter, label: id, category: "shipping", mode: "live", status: "enabled", secretsEnc: "x" } as typeof schema.providerAccounts.$inferInsert);
}, 120_000);
beforeEach(async () => {
  for (const t of [schema.partnerWalletReadings, schema.partnerWallets, schema.staffAlerts, schema.shipments]) await db.delete(t);
  _resetLive(); _resetQuickPost(); logins = asked = refuse = 0;
  bal = { shipmozo: "1154.16", shipmozo_plus: "46,000.50" }; qp = { main: { balance: 369.24, holdAmount: 10 }, cargo: { balance: 0, holdAmount: 0 } };
  const old = new Date(Date.now() - 20 * 86400_000);
  await db.insert(schema.partnerWallets).values([{ id: "wm", label: "Shipmozo", providerAccountIds: ["m1", "m2"], openingPaise: -4_000_000, openingAt: old }, { id: "wv", label: "Velocity", providerAccountIds: ["ve"], openingPaise: -133_700, openingAt: old }]);
}, 60_000);

it("shows the partner's own figure to the paisa, makes the missing wallets, and names an account nobody gave a balance for", async () => {
  expect(await refreshLive({ fetchImpl: f })).toEqual({ failed: [] });
  const c = await courierWallets("2099-01-01"), at = Object.fromEntries(c.wallets.map((w) => [w.wallet.label, [w.fund.paise, w.fund.basis]]));
  // "as of" a far day is a past / future view: today's view is live
  const { istYmd } = await import("@/lib/fin"), now = await courierWallets(istYmd(new Date()));
  expect(Object.fromEntries(now.wallets.map((w) => [w.wallet.label, [w.fund.paise, w.fund.basis]]))).toEqual({ Shipmozo: [115_416, "live"], "Shipmozo Plus": [4_600_050, "live"], "QuickPost B2C": [36_924, "live"], "QuickPost Cargo (B2B)": [0, "live"], Velocity: [-133_700, "calculated"] });
  expect(at.Shipmozo[0]).toBe(115_416);
  expect(now.wallets.find((w) => w.wallet.label === "Shipmozo")!.gap).toBe(4_115_416); expect(now.wallets.find((w) => w.wallet.label === "QuickPost B2C")!.hold).toBe(1_000);
  expect((await accountsWithoutWallet()).map((a) => a.id)).toEqual(["dl"]);
  expect((await walletsOverview()).fundsPaise).toBe(115_416 + 4_600_050 + 36_924 - 133_700);
});

it("a partner without an API: the typed balance plus our entries since", async () => {
  await recordReading("wv", 163_346, "manual", "u", new Date(Date.now() - 60_000));
  await book("ve", 10_000);
  const v = await fund("Velocity"); expect([v.fund.paise, v.fund.basis]).toEqual([163_346 - 11_800, "since"]);
});

it("reads again without a new login, keeps one reading while nothing changed, and rings once for a low wallet", async () => {
  await refreshLive({ fetchImpl: f }); const s = await liveStamp(), rows = (await db.select().from(schema.partnerWalletReadings)).length;
  expect((await alerts()).filter((a) => a === "partner_wallet_low")).toHaveLength(2); // Shipmozo below 2,000, QuickPost below 500
  await refreshLive({ fetchImpl: f }); expect(logins).toBe(2); expect(await liveStamp()).toBe(s); expect((await db.select().from(schema.partnerWalletReadings)).length).toBe(rows);
  bal.shipmozo = "1000"; await refreshLive({ fetchImpl: f }); expect(await liveStamp()).not.toBe(s); expect((await alerts()).filter((a) => a === "partner_wallet_low")).toHaveLength(2);
  const before = asked; await refreshLive({ fetchImpl: f, maxAgeMs: 50_000 }); expect(asked).toBe(before);
});

it("an expired session logs in once more; an answer without a balance is a failure, never zero", async () => {
  await refreshLive({ fetchImpl: f }); refuse = 1; expect((await refreshLive({ fetchImpl: f })).failed).toEqual([]); expect(logins).toBe(3);
  bal.shipmozo = null; qp = { main: {} };
  expect((await refreshLive({ fetchImpl: f })).failed).toHaveLength(2);
  const m = await fund("Shipmozo"); expect([m.fund.paise, m.fund.basis]).toEqual([115_416, "since"]); expect(m.sync).toMatch(/^Failed/);
  const [w] = await db.select().from(schema.partnerWallets).where(eq(schema.partnerWallets.id, "pwl_live_quickpost")); expect(w.lastSyncError).toMatch(/new format/);
});
