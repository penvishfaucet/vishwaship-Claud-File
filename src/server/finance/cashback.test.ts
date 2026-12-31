import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
let books: Record<string, Array<Record<string, unknown>>> = {}, days: number[] = [];
vi.mock("@/server/weight/shipmozo-panel", async (orig) => ({ ...(await orig<object>()), panelSession: async (_: unknown, a: string) => (books[a] ? { token: a } : { missing: true, error: "not saved" }) }));
vi.mock("@/server/shipments/partner-cancel", () => ({ passbookRows: async (t: string, d: number) => { days.push(d); return books[t]; } }));
const { syncCashback, cashbackRates, rechargeLines } = await import("./cashback");
const { snapshot } = await import("./center/engine");
const { importStatement, getWallet, expectedBalance } = await import("./partner-wallets");
const DEC = { from: "2026-12-01", to: "2026-12-31", label: "" }, NOV = { from: "2026-11-01", to: "2026-11-30", label: "" };
const row = (id: number, narration: string, amount: string, created_at: string, x: object = {}) => ({ id, narration, amount, type: "CREDIT", created_at, awb_number: null, transaction_id: `t${id}`, ...x });
const moves = async () => (await db.select().from(schema.partnerWalletMoves)).map((m) => [m.walletId, m.kind, m.amountPaise]).sort();

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.delete(schema.providerAccounts);
  for (const [id, adapter] of [["m1", "shipmozo"], ["p1", "shipmozo_plus"], ["p2", "shipmozo_plus"]]) await db.insert(schema.providerAccounts).values({ id, adapter, label: id, category: "shipping", status: "enabled" } as never);
  const openingAt = new Date("2026-12-01T00:00:00Z");
  await db.insert(schema.partnerWallets).values([{ id: "wm", label: "First", providerAccountIds: ["m1"], openingAt }, { id: "wp", label: "Plus", providerAccountIds: ["p1", "p2"], openingAt }]);
}, 120_000);

it("reads only recharges and promotions, with their sign", () => {
  const r = rechargeLines([row(1, "Wallet Recharged", "50000", "24 Dec 2026, 04:39 PM", { promo_code: "CASHBACK" }), row(2, "Wallet Recharged (Promotion)", "5,500", "24 Dec 2026, 06:05 PM"), row(3, "Wallet Recharged (Promotion)", "500", "25 Dec 2026, 06:05 PM", { type: "DEBIT" }),
    row(4, "Order Cancel amount Received", "482.62", "31 Dec 2026, 04:34 PM", { awb_number: "22784714946653" }), row(5, "Wallet Recharged", "x", "24 Dec 2026, 04:39 PM")]);
  expect(r.map((x) => [x.kind, x.paise])).toEqual([["recharge", 5_000_000], ["cashback", 550_000], ["cashback", -50_000]]);
  expect(r[1]).toMatchObject({ at: "2026-12-24T12:35:00.000Z", ref: "t2" });
});

it("counts each cashback once, on its day, as less direct cost, and never a recharge", async () => {
  books = { shipmozo_plus: [row(1, "Wallet Recharged", "50000", "24 Dec 2026, 04:39 PM"), row(2, "Wallet Recharged (Promotion)", "5500", "24 Dec 2026, 06:05 PM")] };
  const before = (await snapshot(DEC)).now;
  expect(await syncCashback()).toEqual({ added: 1, failed: [] }); expect(await syncCashback()).toEqual({ added: 0, failed: [] });
  expect(days).toEqual([200, 45]); expect(await moves()).toEqual([["wp", "cashback", 550_000]]);
  const s = await snapshot(DEC), item = s.now.direct.find((d) => d.key === "co_cashback")!;
  expect(item.paise).toBe(-550_000); expect(s.now.gross - before.gross).toBe(550_000); expect(s.now.net - before.net).toBe(550_000); expect(s.now.gst).toEqual(before.gst);
  expect((await snapshot(NOV)).now.net).toBe(0); expect(s.months.find((m) => m.period === "2026-12")!.s.net).toBe(s.now.net);
  expect((await expectedBalance(await getWallet("wp"))).movesPaise).toBe(550_000);
  const r = await cashbackRates(); expect([...r.keys()].sort()).toEqual(["p1", "p2"]); expect(r.get("p1")!.rate).toBeCloseTo(5_500 / 55_500, 9);
});

it("an uploaded passbook and the automatic reading never count the same credit twice", async () => {
  const line = (extId: string, paise: number, at: string) => ({ extId, at: new Date(at), amountPaise: paise, description: "Wallet Recharged (Promotion)", awb: null, reference: null, balanceAfterPaise: null });
  await importStatement("wp", [line("a", 550_000, "2026-12-24T12:35:00Z")] as never, "upload", null); expect(await moves()).toEqual([["wp", "cashback", 550_000]]);
  await importStatement("wm", [line("b", 110_000, "2026-12-20T06:30:00Z")] as never, "upload", null); expect(await moves()).toContainEqual(["wm", "recharge", 110_000]);
  books.shipmozo = [row(9, "Wallet Recharged (Promotion)", "1100", "20 Dec 2026, 12:00 PM")];
  expect((await syncCashback()).added).toBe(1); expect(await moves()).toEqual([["wm", "cashback", 110_000], ["wp", "cashback", 550_000]]);
  books.shipmozo = []; expect((await syncCashback()).failed[0]).toMatch(/empty/); expect(await moves()).toHaveLength(2);
});
