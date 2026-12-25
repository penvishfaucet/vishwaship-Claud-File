import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const { snapshot, byCustomer, byCourier, byPartner, chargedIncl } = await import("./engine");
const { pnlByOrg } = await import("../pnl");
const { addExpense, deleteExpense, expensesIn } = await import("../expenses");
const { addSchedule, runSchedules, stopSchedule, importExpenses, EXPENSE_COLUMNS } = await import("./recurring");
const { findings, decideFinding } = await import("./reconcile");
const { balances, customerWallets, courierWallets } = await import("./balances");
const { workbook, csvReport } = await import("./excel");
const { reportPdf } = await import("./pdf");
const { COLS } = await import("./columns");
const { fcPeriod, previousPeriod, scheduleDue } = await import("@/lib/finance-center");

const DAY = "2026-11-10", at = (d = DAY) => new Date(`${d}T12:00:00+05:30`), NOV = { from: "2026-11-01", to: "2026-11-30", label: "November" };
let k = 0;
const led = (wallet: string, kind: string, amount: number, ref: { refType?: string; refId?: string } = {}, when = at()) =>
  db.insert(schema.ledgerEntries).values({ id: `le${++k}`, walletId: wallet, kind, amountPaise: amount, idempotencyKey: `k${k}`, balanceAfterPaise: 0, reservedAfterPaise: 0, createdAt: when, ...ref });
type Ship = Partial<typeof schema.shipments.$inferInsert> & { org?: string; cod?: number; mode?: string; boxes?: number; paid?: number; when?: Date };
async function ship(id: string, { org = "a", cod = 0, mode = "B2C", boxes = 1, paid, when = at(), ...x }: Ship = {}) {
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: org, orderNumber: `N-${id}`, mode, paymentType: cod ? "cod" : "prepaid", codAmountPaise: cod, declaredValuePaise: 1000, consignee: { name: `Buyer ${id}` }, status: "booked" });
  await db.insert(schema.packages).values({ id: `p_${id}`, orderId: `o_${id}`, count: boxes, actualWeightGrams: 500, lengthMm: 100, breadthMm: 100, heightMm: 100 } as never);
  await db.insert(schema.shipments).values({ id, orgId: org, orderId: `o_${id}`, providerAccountId: "pa", provider: "demo", carrierCode: "demo", carrierName: "Demo Express", serviceName: "S", awb: `00${id}`, bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 11_800, costPaise: 7_000, chargeableWeightGrams: 500, createdAt: when, lastEventAt: when, deliveredAt: x.status && x.status !== "delivered" ? null : when, ...x } as never);
  if (paid !== 0) await led(`w_${org}`, "shipment_debit", -(paid ?? 11_800), { refType: "shipment", refId: id }, when);
}
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values(["a", "b", "own"].map((id) => ({ id, name: `Co ${id}`, businessName: `Co ${id}`, merchantId: `VS-${id}` })));
  await db.insert(schema.wallets).values([{ id: "w_a", orgId: "a", postedPaise: 50_000 }, { id: "w_b", orgId: "b", postedPaise: -2_000 }, { id: "w_own", orgId: "own", postedPaise: 9_999 }]);
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "demo", category: "shipping", label: "Demo account", status: "enabled" });
  await db.insert(schema.pricingSettings).values([{ key: "own_accounts", value: ["own"] }]);
  await ship("DEL1"); await ship("COD1", { cod: 99_900 }); await ship("BIG1", { mode: "B2B", boxes: 5, sellPaise: 59_000, costPaise: 40_000, paid: 59_000 });
  await ship("LOSS1", { org: "b", costPaise: 15_000 }); await ship("LOST1", { status: "lost" }); await ship("MOVE1", { status: "in_transit" }); await ship("NOCOST", { costPaise: 0 });
  await ship("OWN1", { org: "own" }); await ship("OCT1", { when: at("2026-10-31") }); await ship("SHORT1", { paid: 10_000 });
  // cancelled: all back / part back / not back, and one the courier kept money for
  await ship("CAN1", { status: "cancelled" }); await led("w_a", "refund_credit", 11_800, { refType: "shipment", refId: "CAN1" });
  await ship("CAN2", { status: "cancelled" }); await led("w_a", "refund_credit", 5_000, { refType: "shipment", refId: "CAN2" });
  await ship("CAN3", { status: "cancelled" }); await led("w_a", "refund_credit", 11_800, { refType: "shipment", refId: "CAN3" }); await led("w_a", "courier_charge", -1_180, { refType: "shipment", refId: "CAN3" });
  // RTO: customer ₹47.20, courier bill ₹30 + GST
  await ship("RTO1", { status: "rto_delivered" }); await db.insert(schema.rtoCharges).values({ id: "r1", orgId: "a", shipmentId: "RTO1", chargedPaise: 4_720 } as never); await led("w_a", "rto_charge", -4_720, { refType: "shipment", refId: "RTO1" });
  const bill = (id: string, kind: string) => ({ id, kind, supplierName: "Demo Courier", number: id, docDate: at(), taxablePaise: 10_000, cgstPaise: 900, sgstPaise: 900, totalPaise: 11_800, taxPeriod: "2026-11" });
  await db.insert(schema.courierBills).values([bill("INV1", "invoice"), { ...bill("CN1", "credit_note"), taxablePaise: 1_000, cgstPaise: 90, sgstPaise: 90, totalPaise: 1_180 }] as never);
  await db.insert(schema.courierBillLines).values([{ id: "l1", billId: "INV1", awb: "00RTO1", shipmentId: "RTO1", chargeType: "forward", taxablePaise: 7_000, gstPaise: 1_260, totalPaise: 8_260 }, { id: "l2", billId: "INV1", awb: "00RTO1", shipmentId: "RTO1", chargeType: "rto", taxablePaise: 3_000, gstPaise: 540, totalPaise: 3_540 },
    { id: "l3", billId: "INV1", awb: "00CAN3", shipmentId: "CAN3", chargeType: "forward", taxablePaise: 2_000, gstPaise: 900, totalPaise: 2_900 }]);
  // weight: customer ₹23.60, courier ₹15
  await ship("WGT1"); await db.insert(schema.weightDisputes).values({ id: "wd1", orgId: "a", shipmentId: "WGT1", declaredGrams: 500, carrierGrams: 900, revisedChargeableGrams: 1000, chargePaise: 2_360, deadlineAt: at(), status: "charged", chargedAt: at(), courierExtraPaise: 1_500, createdAt: at() }); await led("w_a", "weight_charge", -2_360, { refType: "weight_dispute", refId: "wd1" });
  // money that is not income
  await led("w_a", "recharge_credit", 500_000); await db.insert(schema.codReceipts).values({ id: "cr1", awb: "00COD1", shipmentId: "COD1", orgId: "a", amountPaise: 99_900, expectedPaise: 99_900, status: "matched", remittedOn: at() });
  await addExpense("u", { category: "Office rent", date: DAY, amountRupees: 118, gstRupees: 18, gstCredit: true }); await addExpense("u", { category: "Domain renewal", date: DAY, amountRupees: 50 }); await addExpense("u", { category: "Office rent", date: "2026-10-20", amountRupees: 100 });
}, 120_000);
const of = async (id: string) => (await snapshot(NOV, "booking", { trend: false, compare: false })).lines.find((l) => l.id === id)!;

describe("engine", () => {
  it("agrees with Profit & Loss and keeps revenue, cost and GST apart", async () => {
    const s = await snapshot(NOV), p = await pnlByOrg({ from: new Date("2026-11-01T00:00:00+05:30"), to: new Date("2026-11-30T23:59:59.999+05:30") }), ex = await expensesIn({ from: new Date("2026-11-01T00:00:00+05:30"), to: new Date("2026-11-30T23:59:59.999+05:30") });
    const gone = s.lines.filter((l) => l.group === "cancelled").reduce((t, l) => t + l.profit, 0);
    expect(s.now.net).toBe(p.total.netProfit - ex.total + gone);
    expect(s.now.gross).toBe(s.now.netRevenue - s.now.directTotal); expect(s.now.net).toBe(s.now.gross - s.now.opexTotal);
    expect(s.now.finalGross + s.now.provisionalGross).toBe(s.now.gross);
    expect(s.now.opexTotal).toBe(15_000); // rent before GST ₹100 (GST claimable) + domain ₹50
    expect(s.lines.some((l) => l.id === "OWN1" || l.id === "OCT1")).toBe(false);
    expect(s.before!.shipments).toBe(1); expect(s.months.find((m) => m.period === "2026-11")!.s.net).toBe(s.now.net);
    for (const g of [byCustomer, byCourier, byPartner]) expect(g(s.lines).reduce((t, x) => t + x.gross, 0)).toBe(s.lines.reduce((t, l) => t + l.profit, 0));
  });
  it("delivered, COD, multi-box, lost, moving and missing cost", async () => {
    const d = await of("DEL1"); expect([d.revenue, d.cost, d.gstOut, d.profit]).toEqual([10_000, 7_000, 1_800, 3_000]);
    const c = await of("COD1"); expect(c.codPaise).toBe(99_900); expect(c.revenue).toBe(10_000); // COD is never revenue
    const b = await of("BIG1"); expect(b.boxes).toBe(5); expect(chargedIncl(b)).toBe(59_000);
    expect((await of("MOVE1")).final).toBe(false); expect((await of("LOST1")).group).toBe("lost");
    const m = await of("NOCOST"); expect([m.recon, m.final]).toEqual(["Missing Data", false]);
    expect((await of("LOSS1")).profit).toBeLessThan(0); expect((await of("SHORT1")).recon).toBe("Mismatch Detected");
  });
  it("cancelled: only what the records say", async () => {
    const a = await of("CAN1"); expect([a.revenue, a.cost, a.refundDue]).toEqual([0, 0, 0]);
    const b = await of("CAN2"); expect([b.revenue, b.refundDue]).toEqual([0, 6_800]); // money owed back is not revenue
    const c = await of("CAN3"); expect([c.revenue, c.cost, c.profit]).toEqual([1_000, 2_000, -1_000]);
  });
  it("RTO and weight", async () => {
    const r = await of("RTO1"); expect([r.chRto.pre, r.coRto.pre, r.recon, r.final]).toEqual([4_000, 3_000, "Reconciled", true]);
    const w = await of("WGT1"); expect([w.chWeight.pre, w.coWeight.pre, w.profit]).toEqual([2_000, 1_500, 3_500]);
  });
  it("counts by delivery date when asked", async () => {
    await ship("CROSS", { when: at("2026-09-28"), deliveredAt: at("2026-10-05") }); const sep = { from: "2026-09-01", to: "2026-09-30", label: "" }, oct = { from: "2026-10-01", to: "2026-10-30", label: "" }, o = { trend: false, compare: false };
    const ids = async (p: typeof sep, b: "booking" | "delivery") => (await snapshot(p, b, o)).lines.map((l) => l.id);
    expect(await ids(sep, "booking")).toContain("CROSS"); expect(await ids(oct, "booking")).not.toContain("CROSS"); expect(await ids(oct, "delivery")).toContain("CROSS"); expect(await ids(sep, "delivery")).not.toContain("CROSS");
  });
});

describe("expenses", () => {
  it("recurring bills are made once, spread, and stop", async () => {
    const due = scheduleDue({ startsOn: "2026-01-31", endsOn: null, frequency: "annual", spread: true, amountPaise: 100_000, gstPaise: 0 }, "2026-12-31");
    expect(due.length).toBe(12); expect(due[1].day).toBe("2026-02-28"); expect(due.reduce((t, d) => t + d.amountPaise, 0)).toBe(100_000);
    const { id, added } = await addSchedule("u", { title: "Hosting", category: "Hosting (Hostinger)", amountPaise: 1_000, gstPaise: 0, gstCredit: false, frequency: "monthly", spread: false, startsOn: "2025-12-05" });
    expect(added).toBeGreaterThan(0); expect(await runSchedules()).toBe(0); expect(await runSchedules()).toBe(0);
    const [row] = await db.select().from(schema.businessExpenses).where(eq(schema.businessExpenses.scheduleId, id)); await expect(deleteExpense("u", row.id)).rejects.toThrow("recurring");
    await stopSchedule("u", id); expect(await runSchedules(new Date("2027-12-31T00:00:00Z"))).toBe(0);
    await db.delete(schema.businessExpenses).where(eq(schema.businessExpenses.scheduleId, id));
  });
  it("a file twice adds nothing; a closed month takes nothing", async () => {
    const csv = Buffer.from(`${EXPENSE_COLUMNS.join(",")}\n2026-08-05,Travel,Trip,,500,90,yes,B1,UPI,yes,\n2026-08-05,Travel,Trip,,500,90,yes,B1,UPI,yes,\n2026-08-06,,x,,10,0,,,,,\n`);
    expect(await importExpenses("u", "x.csv", csv)).toMatch(/^2 expense\(s\) added, 1 not added/); expect(await importExpenses("u", "x.csv", csv)).toMatch(/^0 expense\(s\) added, 2 already here/);
    await db.insert(schema.finPeriods).values({ period: "2026-07", status: "locked" } as never); await expect(addExpense("u", { category: "Travel", date: "2026-07-05", amountRupees: 5 })).rejects.toThrow("closed");
  });
});

it("periods follow India time and the April year", () => {
  const now = new Date("2026-12-31T19:00:00Z"); // 1 January 2027 in India
  expect(fcPeriod("today", now).from).toBe("2027-01-01"); expect(fcPeriod("this_fy", now)).toMatchObject({ from: "2026-04-01", to: "2027-01-01" }); expect(fcPeriod("last_quarter", now)).toMatchObject({ from: "2026-10-01", to: "2026-12-31" });
  expect(previousPeriod(NOV)).toEqual({ from: "2026-10-01", to: "2026-10-31" }); expect(previousPeriod({ from: "2026-11-05", to: "2026-11-06" })).toEqual({ from: "2026-11-03", to: "2026-11-04" });
  expect(previousPeriod({ preset: "this_month", from: "2026-12-01", to: "2026-12-25" })).toEqual({ from: "2026-11-01", to: "2026-11-25" }); expect(previousPeriod({ preset: "this_fy", from: "2026-04-01", to: "2026-12-25" })).toEqual({ from: "2025-04-01", to: "2025-12-25" });
});

it("reconciliation finds each problem, and a decision opens again when the amount changes", async () => {
  const s = await snapshot(NOV, "booking", { trend: false, compare: false }), f = await findings(s), has = (c: string, id: string) => f.some((x) => x.key === `${c}:${id}`);
  for (const [c, id] of [["cost_missing", "NOCOST"], ["wallet", "SHORT1"], ["refund_customer", "CAN2"], ["refund_courier", "CAN3"], ["gst", "l3"], ["cod_customer", "cr1"], ["loss", "LOSS1"]]) expect(has(c, id), `${c}:${id}`).toBe(true);
  expect(has("refund_customer", "CAN1")).toBe(false); expect(has("cod_courier", "COD1")).toBe(false);
  const x = f.find((y) => y.key === "wallet:SHORT1")!; expect(x.paise).toBe(-1_800); await decideFinding("u", { key: x.key, status: "resolved", note: "agreed", paise: x.paise });
  expect((await findings(s)).find((y) => y.key === x.key)!.status).toBe("Resolved"); expect((await of("SHORT1")).recon).toBe("Resolved");
  await db.update(schema.finFindings).set({ amountPaise: 1 }); expect((await findings(s)).find((y) => y.key === x.key)!.status).not.toBe("Resolved"); await db.delete(schema.finFindings);
});

it("wallets are balances; what is not known is not zero", async () => {
  const w = await customerWallets("2099-01-01"); expect([w.liability, w.owed]).toEqual([50_000, 2_000]); // own account left out
  await db.insert(schema.partnerWallets).values({ id: "pw", label: "Demo wallet", providerAccountIds: ["pa"], openingPaise: 100_000, openingAt: at("2026-10-01") });
  const none = await courierWallets("2026-11-30", "2026-11-01"); expect([none.hold, none.deposits, none.wallets[0].shown]).toEqual([null, null, null]); expect(none.wallets[0].sync).toBe("Not synced");
  const before = none.total!, net = (await snapshot(NOV)).now.net; await db.insert(schema.partnerWalletMoves).values({ id: "mv", walletId: "pw", kind: "recharge", amountPaise: 70_000, at: at() });
  expect((await courierWallets("2026-11-30")).total).toBe(before + 70_000); expect((await snapshot(NOV)).now.net).toBe(net); // a recharge is not an expense
});

/** Works out the formulas in the file the way Excel does, without the values we stored next to them. */
function calc(wb: import("exceljs").Workbook) {
  const memo = new Map<string, unknown>(), num = (v: unknown) => (typeof v === "number" ? v : 0), col = (c: string) => [...c].reduce((t, x) => t * 26 + x.charCodeAt(0) - 64, 0);
  const cell = (sh: string, c: string, r: number): unknown => { const key = `${sh}!${c}${r}`; if (memo.has(key)) return memo.get(key); const v = wb.getWorksheet(sh)!.getCell(r, col(c)).value as { formula?: string } | null; const x = v && typeof v === "object" && "formula" in v ? run(sh, v.formula!) : v instanceof Date ? 1 : v; memo.set(key, x); return x; };
  const range = (sh: string, a: string, r1: number, r2: number) => { const last = Math.min(r2, wb.getWorksheet(sh)!.rowCount), out: unknown[] = []; for (let r = r1; r <= last; r++) out.push(cell(sh, a, r)); return out; };
  function run(sh: string, f: string): unknown {
    const js = f.replace(/"[^"]*"|(?:'([^']+)'!)?\$?([A-Z]{1,2})\$?(\d+)(?::\$?[A-Z]{1,2}\$?(\d+))?|<>|(?<![<>=])=(?!=)/g, (m, s, c, r, r2) => m[0] === '"' ? m : m === "<>" ? "!==" : m === "=" ? "===" : r2 ? `G(${JSON.stringify(s ?? sh)},"${c}",${r},${r2})` : `C(${JSON.stringify(s ?? sh)},"${c}",${r})`);
    const SUM = (...a: unknown[]) => a.flat().reduce((t: number, v) => t + num(v), 0), SUMIFS = (v: unknown[], c: unknown[], k: string) => v.reduce((t: number, x, i) => t + ((k.startsWith("<>") ? c[i] !== k.slice(2) : c[i] === k) ? num(x) : 0), 0);
    return new Function("C", "G", "SUM", "SUMIFS", "SUBTOTAL", "IF", `return ${js}`)((s: string, c: string, r: number) => cell(s, c, r) ?? 0, range, SUM, SUMIFS, (_: number, v: unknown[]) => SUM(v), (a: unknown, b: unknown, c: unknown) => (a ? b : c));
  }
  return cell;
}
it("Excel, PDF and CSV carry the figures of the screen", async () => {
  const s = await snapshot(NOV), b = await balances("2026-11-30", "2026-11-01"), f = await findings(s), buf = await workbook(s, b, f), wb = new (await import("exceljs")).default.Workbook(); await wb.xlsx.load(buf as unknown as ArrayBuffer);
  expect(wb.worksheets.map((w) => w.name)).toEqual(["Executive Summary", "Profit & Loss Statement", "All Orders", "Pickup & Manifest", "In Transit", "Out for Delivery", "Delivered Orders", "NDR Orders", "RTO Orders", "Cancelled Orders", "Lost & Damaged Orders", "Customer-wise Profitability", "Courier-wise Profitability", "Operating Expenses", "Manual Overhead Expenses", "Courier Wallet Balances", "Courier Wallet Transactions", "Customer Wallet Balances", "Customer Wallet Transactions", "GST Summary", "GST Transaction Details", "COD Reconciliation", "Refunds & Adjustments", "Weight Disputes", "Financial Reconciliation"]);
  const all = wb.getWorksheet("All Orders")!; expect(COLS.length).toBe(51); expect(all.getCell("A4").value).toBe(s.lines[0].awb); expect(String(all.getCell("A4").value).startsWith("00")).toBe(true); expect(all.getCell("A3").value).toBe("AWB Number"); expect(all.getCell("B3").value).toBe("Customer / Merchant Name");
  const read = (w: typeof wb) => { const c = calc(w), pl = w.getWorksheet("Profit & Loss Statement")!, out: Record<string, number> = {}; for (let r = 1; r <= pl.rowCount; r++) out[String(pl.getCell(r, 1).value)] = Math.round((c("Profit & Loss Statement", "B", r) as number) * 100); return { out, c }; };
  const { out, c } = read(wb), n = s.now;
  expect(out["TOTAL NET REVENUE (excl. GST)"]).toBe(n.netRevenue); expect(out["TOTAL DIRECT COSTS"]).toBe(n.directTotal); expect(out["C. GROSS PROFIT"]).toBe(n.gross); expect(out["TOTAL OPERATING EXPENSES"]).toBe(n.opexTotal); expect(out["E. NET PROFIT / LOSS BEFORE INCOME TAX"]).toBe(n.net); expect(out["New rows typed in this file"]).toBe(0);
  s.lines.forEach((l, i) => { expect(Math.round((c("All Orders", "AU", i + 4) as number) * 100), l.id).toBe(l.profit); expect(Math.round((c("All Orders", "AJ", i + 4) as number) * 100), l.id).toBe(chargedIncl(l)); });
  // a new overhead typed into the file moves the profit
  const mo = wb.getWorksheet("Manual Overhead Expenses")!, r = mo.rowCount + 1; mo.getCell(r, 2).value = "Party"; mo.getCell(r, 10).value = 25; expect(read(wb).out["E. NET PROFIT / LOSS BEFORE INCOME TAX"]).toBe(n.net - 2_500);
  const csv = (await csvReport("orders", s, async () => f))!; expect(csv.trim().split("\r\n").length).toBe(s.lines.length + 1);
  for (const d of [false, true]) { const p = await reportPdf(s, b, f, d); expect(Buffer.from(p.slice(0, 4)).toString()).toBe("%PDF"); }
  if (process.env.FC_OUT) { const { writeFileSync } = await import("node:fs"); writeFileSync(`${process.env.FC_OUT}/r.xlsx`, buf); writeFileSync(`${process.env.FC_OUT}/e.pdf`, await reportPdf(s, b, f, false)); writeFileSync(`${process.env.FC_OUT}/d.pdf`, await reportPdf(s, b, f, true)); }
}, 60_000);

it("alerts are told once and can be switched off", async () => {
  const { financeAlerts, saveAlertConfig, ALERT_DEFAULT } = await import("./alerts"), now = new Date("2026-11-20T06:00:00Z"), n = async () => (await db.select().from(schema.staffAlerts)).filter((a) => a.id.startsWith("fin_fc_"));
  await saveAlertConfig("u", { ...ALERT_DEFAULT, off: ["loss"] }); await financeAlerts(now); const first = await n();
  expect(first.length).toBeGreaterThan(0); expect(first.some((a) => a.id.includes("loss"))).toBe(false); await financeAlerts(now); expect((await n()).length).toBe(first.length);
  await saveAlertConfig("u", ALERT_DEFAULT); await financeAlerts(now); expect((await n()).some((a) => a.id.includes("loss"))).toBe(true);
});
