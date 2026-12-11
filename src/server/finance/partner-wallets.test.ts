import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

// Real SQL on in-memory PGlite.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));

const pw = await import("./partner-wallets");
const { rowsFromTable } = await import("@/lib/partner-statement");

const T0 = new Date("2026-12-10T04:30:00Z"); // 10 Dec 10:00 IST
const at = (h: number) => new Date(T0.getTime() + h * 3600_000);
let n = 0;
async function ship(awb: string, costPre: number, extra: Partial<typeof schema.shipments.$inferInsert> = {}) {
  n++;
  await db.insert(schema.orders).values({ id: `o${n}`, orgId: "c1", orderNumber: `N${n}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s${n}`, orgId: "c1", orderId: `o${n}`, providerAccountId: "pa_smz", provider: "shipmozo", carrierCode: "xb", carrierName: "XpressBees", serviceName: "S",
    awb, bookingStatus: "confirmed", status: "in_transit", quoteId: "q", sellPaise: costPre * 2, costPaise: costPre, chargeableWeightGrams: 500, createdAt: at(n), ...extra });
}

let wid = "";
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values([{ id: "pa_smz", adapter: "shipmozo", category: "shipping", label: "Shipmozo B2C", status: "enabled" }, { id: "pa_vel", adapter: "velocity", category: "shipping", label: "Velocity", status: "enabled" }]);
  await db.insert(schema.users).values({ id: "u_owner", kind: "staff", name: "Owner", email: "o@example.test", staffRole: "owner" });
  await db.insert(schema.orgs).values({ id: "c1", name: "Asha", businessName: "Asha" });
  wid = await pw.saveWallet("u_owner", { label: "Shipmozo B2C", accountIds: ["pa_smz"], openingRupees: "6000", openingAt: T0 });
  await ship("AWB1", 10_000); // ₹100 + GST = ₹118
  await ship("AWB2", 20_000); // ₹236
  await ship("AWB3", 10_000, { status: "cancelled", bookingStatus: "cancelled" }); // charged then refunded (cancelled bookings carry booking_status cancelled)
  await ship("", 10_000, { status: "cancelled", bookingStatus: "cancelled", awb: null }); // never got an AWB: never charged
  await ship("AWB4", 10_000, { freightPayer: "receiver" }); // FoD: ₹0
  await ship("AWB5", 10_000, { status: "rto_delivered" }); // RTO still to come
});

describe("courier partner wallets", () => {
  it("works out the expected balance from Vishwaship's own records", async () => {
    const w = await pw.getWallet(wid);
    const e = await pw.expectedBalance(w, at(24));
    expect(e).toMatchObject({ openingPaise: 600_000, bookings: 4, cancelled: 1, fod: 1, bookingsPaise: 11_800 + 23_600 + 11_800, rtoCount: 1, rtoOpenPaise: 11_800 });
    expect(e.expectedPaise).toBe(600_000 - 47_200);
  });

  it("a balance within the open RTO estimate is a match; below it is short and rings the bell", async () => {
    expect((await pw.recordReading(wid, 600_000 - 47_200 - 11_800, "manual", "u_owner", at(24))).status).toBe("match");
    const r = await pw.recordReading(wid, 200_000, "manual", "u_owner", at(25));
    expect(r.status).toBe("short");
    const alerts = await db.select().from(schema.staffAlerts);
    expect(alerts.some((a) => a.kind === "partner_wallet_short" && a.title.includes("Shipmozo B2C"))).toBe(true);
  });

  it("a recharge raises the expected balance", async () => {
    await pw.addMove("u_owner", wid, { kind: "recharge", rupees: "1000", at: at(20) });
    expect((await pw.expectedBalance(await pw.getWallet(wid), at(26))).expectedPaise).toBe(600_000 - 47_200 + 100_000);
  });

  it("judges the uploaded passbook line by line and never double counts", async () => {
    const table = [
      ["Txn ID", "Date", "AWB", "Description", "Debit", "Credit", "Balance"],
      ["t1", "10-12-2026 11:00", "AWB1", "Freight charges", "118", "", "5882"],
      ["t2", "10-12-2026 12:00", "AWB2", "Freight charges", "300", "", "5582"], // ₹64 more than booked
      ["t3", "10-12-2026 12:30", "AWB2", "Freight charges", "300", "", "5282"], // again
      ["t4", "10-12-2026 13:00", "", "Service charge", "2000", "", "3282"], // no AWB
      ["t5", "10-12-2026 14:00", "AWB999", "Freight charges", "500", "", "2782"], // not ours
      ["t6", "10-12-2026 15:00", "AWB5", "RTO charges", "118", "", "2664"],
      ["t7", "10-12-2026 16:00", "", "Wallet recharge UPI", "", "1000", "3664"], // matches the recharge recorded above
    ];
    const rows = rowsFromTable(table).rows;
    const r = await pw.importStatement(wid, rows, "upload", "u_owner");
    expect(r.added).toBe(7);
    const lines = await db.select().from(schema.partnerStatementLines);
    const v = Object.fromEntries(lines.map((l) => [l.extId, l.verdict]));
    expect(v).toEqual({ "id:t1": "ok", "id:t2": "over", "id:t3": "duplicate", "id:t4": "unknown", "id:t5": "not_ours", "id:t6": "ok", "id:t7": "recharge" });
    expect(lines.find((l) => l.extId === "id:t2")?.diffPaise).toBe(-6_400);
    // the recharge in the passbook matched the one already recorded: not added twice
    expect((await db.select().from(schema.partnerWalletMoves)).filter((m) => m.kind === "recharge")).toHaveLength(1);
    const again = await pw.importStatement(wid, rows, "upload", "u_owner");
    expect(again.added).toBe(0);
    const view = await pw.walletView(wid);
    expect(view.problems.count).toBe(4);
    expect(view.problems.paise).toBe(6_400 + 30_000 + 200_000 + 50_000);
    expect(view.expected.rtoTakenPaise).toBe(11_800);
    expect(view.expected.openPaise).toBe(0);
    // the passbook's last closing balance was recorded as a reading
    const st = view.readings.find((x) => x.source === "statement");
    expect(st?.actualPaise).toBe(366_400);
    expect(st?.at.toISOString()).toBe("2026-12-10T10:30:00.000Z");
  });

  it("a resolved line leaves the problem list", async () => {
    const [l] = await db.select().from(schema.partnerStatementLines).where((await import("drizzle-orm")).eq(schema.partnerStatementLines.extId, "id:t4"));
    await pw.resolveLine("u_owner", l.id, "complaint_raised");
    expect((await pw.walletView(wid)).problems.count).toBe(3);
  });

  it("Vishwaship's own passbook: running balance, and a refund for an older booking cancelled after the opening", async () => {
    await ship("OLD1", 20_000, { status: "cancelled", createdAt: at(-5) }); // booked before the opening: inside the opening balance
    await db.insert(schema.shipmentEvents).values({ id: "ev1", shipmentId: `s${n}`, dedupeKey: "c", status: "cancelled", occurredAt: at(30), source: "manual" });
    const w = await pw.getWallet(wid);
    const l = await pw.walletLedger(w, at(40));
    expect(l[0]).toMatchObject({ kind: "opening", balancePaise: 600_000 });
    const old = l.filter((x) => x.awb === "OLD1");
    expect(old).toEqual([expect.objectContaining({ kind: "cancel_refund", amountPaise: 23_600 })]);
    expect(l.filter((x) => x.awb === "AWB3").map((x) => x.amountPaise)).toEqual([-11_800, 11_800]);
    expect(l.some((x) => x.awb === "AWB4")).toBe(false); // FoD
    expect(l[l.length - 1].balancePaise).toBe((await pw.expectedBalance(w, at(40))).expectedPaise);
    expect(l[l.length - 1].balancePaise).toBe(600_000 + 100_000 - 47_200 + 23_600);
  });

  it("one partner account cannot be on two wallets", async () => {
    await expect(pw.saveWallet("u_owner", { label: "Again", accountIds: ["pa_smz"], openingRupees: "0" })).rejects.toThrow(/already on another wallet/);
  });

  it("a postpaid (bill-based) partner shows what we owe, apart from the wallet total, and a paid bill lowers it", async () => {
    await db.insert(schema.providerAccounts).values({ id: "pa_dlb", adapter: "delhivery_b2b", category: "shipping", label: "Delhivery B2B", status: "enabled" });
    const before = (await pw.walletsOverview()).fundsPaise;
    const id = await pw.saveWallet("u_owner", { label: "Delhivery B2B", accountIds: ["pa_dlb"], openingRupees: "", owedRupees: "5917.24", billing: "postpaid", openingAt: T0 });
    n++;
    await db.insert(schema.orders).values({ id: `o${n}`, orgId: "c1", orderNumber: `N${n}`, mode: "B2B", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
    await db.insert(schema.shipments).values({ id: `s${n}`, orgId: "c1", orderId: `o${n}`, providerAccountId: "pa_dlb", provider: "delhivery_b2b", carrierCode: "dl", carrierName: "Delhivery", serviceName: "S",
      awb: "LR1", bookingStatus: "confirmed", status: "in_transit", quoteId: "q", sellPaise: 200_000, costPaise: 100_000, chargeableWeightGrams: 50_000, createdAt: at(1) });
    let o = await pw.walletsOverview();
    expect(o.owedPaise).toBe(591_724 + 118_000);
    expect(o.fundsPaise).toBe(before);
    await pw.addMove("u_owner", id, { kind: "recharge", rupees: "5917.24", at: at(2), reference: "BPK26187414" });
    o = await pw.walletsOverview();
    expect(o.owedPaise).toBe(118_000);
    await pw.recordReading(id, -118_000, "manual", "u_owner");
    const alerts = await db.select().from(schema.staffAlerts);
    expect(alerts.some((a) => a.kind === "partner_wallet_low" && a.title.includes("Delhivery B2B"))).toBe(false);
  });
});
