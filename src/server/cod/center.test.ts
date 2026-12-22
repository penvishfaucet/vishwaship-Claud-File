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

const rc = await import("./receipts");
const po = await import("./payouts");
const cc = await import("./center");
const st = await import("./statement");
const re = await import("./remit-email");
const { devOutbox } = await import("@/server/email/transport");

const X = "org_cc_x";
const NOW = new Date("2026-12-02T12:00:00+05:30"); // a Wednesday
const at = (d: string) => new Date(`${d}T12:00:00+05:30`);
let n = 0;
async function ship(o: { cod: number; status?: string; delivered?: string; payment?: "cod" | "fod" | "prepaid" }) {
  n++;
  await db.insert(schema.orders).values({ id: `o_cc${n}`, orgId: X, orderNumber: `CC${n}`, mode: "B2B", paymentType: o.payment ?? "cod", codAmountPaise: o.payment === "prepaid" ? 0 : o.cod, declaredValuePaise: o.cod, status: "booked",
    consignee: { name: `Buyer ${n}`, mobile: "9876543210", line1: "x", city: "Haridwar", state: "Uttarakhand", pincode: "249401" } });
  await db.insert(schema.shipments).values({ id: `s_cc${n}`, orgId: X, orderId: `o_cc${n}`, providerAccountId: "pa", provider: "demo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "S", awb: `3232985${String(70 + n)}00`,
    bookingStatus: "confirmed", status: o.status ?? "delivered", quoteId: "q", sellPaise: 10_000, costPaise: 8_000, chargeableWeightGrams: 500, deliveredAt: o.status && o.status !== "delivered" ? null : at(o.delivered ?? "2026-11-20") });
  return { id: `s_cc${n}`, awb: `3232985${String(70 + n)}00` };
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.pricingSettings).values({ key: "free_trial", value: { enabled: false, days: 30, startsOn: "2026-11-26" } }).onConflictDoNothing();
  await db.insert(schema.orgs).values({ id: X, name: X, businessName: "Ganga Test" });
  await db.insert(schema.wallets).values({ id: `w_${X}`, orgId: X, postedPaise: -5_000 }); // ₹50 owed → recovered from COD
  await db.insert(schema.users).values({ id: "usr_cc", kind: "customer", orgId: X, name: "Owner", email: "owner@ganga.test", emailVerifiedAt: new Date() });
});

describe("COD Center buckets, payout, statement and email", () => {
  const s: Record<string, { id: string; awb: string }> = {};
  it("puts each COD order in exactly one stage (FOD + COD counts; RTO, cancelled and prepaid do not)", async () => {
    s.transit = await ship({ cod: 10_000, status: "in_transit" });
    s.ofd = await ship({ cod: 15_000, status: "out_for_delivery" });
    s.waiting = await ship({ cod: 20_000 }); // delivered, courier not paid
    s.due = await ship({ cod: 40_000, delivered: "2026-11-20" }); // file uploaded 24 Nov → payday Wed 25 Nov → due now
    s.fodcod = await ship({ cod: 30_000, delivered: "2026-11-20", payment: "fod" }); // FOD + COD, courier paid → due now
    s.later = await ship({ cod: 25_000, delivered: "2026-11-30" }); // file uploaded Thu 3 Dec → Sat 5 Dec
    await ship({ cod: 99_000, status: "rto_delivered" });
    await ship({ cod: 99_000, status: "cancelled" });
    await ship({ cod: 99_000, payment: "prepaid" });
    const rows = [s.due, s.fodcod, s.later].map((x, i) => ({ line: i + 2, awb: x.awb, amountPaise: [40_000, 30_000, 25_000][i], utr: "DELH1", remittedOn: at(i === 2 ? "2026-12-02" : "2026-11-24") }));
    const imp = await rc.importCodReceipts(rows, { source: "courier_file", actorUserId: "st", commit: true });
    expect(imp.rows.map((r) => r.status)).toEqual(["matched", "matched", "matched"]); // FOD + COD is a COD order
    await db.update(schema.codReceipts).set({ createdAt: at("2026-11-24") });
    await db.update(schema.codReceipts).set({ createdAt: at("2026-12-03") }).where(eq(schema.codReceipts.awb, s.later.awb));

    const lines = await cc.codLines({ orgId: X, now: NOW });
    const bucket = Object.fromEntries(lines.map((l) => [l.shipmentId, l.bucket]));
    expect(bucket).toEqual({ [s.transit.id]: "in_transit", [s.ofd.id]: "in_transit", [s.waiting.id]: "awaiting_courier", [s.due.id]: "ready", [s.fodcod.id]: "ready", [s.later.id]: "upcoming" });
    expect(lines.find((l) => l.shipmentId === s.later.id)?.payOn).toBe("2026-12-05");

    const sm = await cc.codSummary({ orgId: X, now: NOW });
    expect([sm.inTransit.orders, sm.inTransit.paise]).toEqual([2, 25_000]);
    expect(sm.awaitingCourier.paise).toBe(20_000);
    expect(sm.courierPaid.paise).toBe(95_000);
    expect(sm.delivered.paise).toBe(115_000);
    // next payout is today: 40,000 + 30,000 COD minus the ₹50 owed
    expect(sm.next).toMatchObject({ day: "2026-12-02", netPaise: 65_000, orders: 2 });
    expect(cc.pickLines(sm.lines, "next", sm.next!.day).map((l) => l.shipmentId).sort()).toEqual([s.due.id, s.fodcod.id].sort());
  }, 60_000);

  it("today's payout pays each order once, recovers the dues, and the statement + email carry every order", async () => {
    await po.savePayoutAccount(X, { holderName: "Ganga Test", accountNumber: "001234567890", ifsc: "HDFC0001234", bankName: "HDFC" }, "st");
    const run = await po.createPayoutRun(null, [X], NOW);
    expect(run.made).toHaveLength(1);
    expect(run.made[0]).toMatchObject({ netPaise: 65_000, shipments: 2 });
    expect((await po.createPayoutRun(null, [X], NOW)).made).toHaveLength(0); // never twice

    const sm = await cc.codSummary({ orgId: X, now: NOW });
    expect(sm.processing).toMatchObject({ orders: 2, payouts: 1, netPaise: 65_000 });
    expect(sm.next).toMatchObject({ day: "2026-12-02", netPaise: 65_000 });

    // NEFT file keeps the account number (leading zeros) and the amount
    const bank = await po.bankFileRows([run.made[0].id]);
    expect(bank.rows[0].slice(0, 5)).toEqual(["Ganga Test", "001234567890", "HDFC0001234", "HDFC", "650.00"]);

    const paid = await po.markPayoutsPaid([{ id: run.made[0].id, reference: "HDFCN52026120212345" }]);
    expect(paid).toHaveLength(1);
    expect((await po.markPayoutsPaid([{ id: run.made[0].id, reference: "AGAIN123" }]))).toHaveLength(0); // already paid
    const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.queue, "cod.remit_email"));
    expect(jobs).toHaveLength(1);

    const stm = (await st.payoutStatement(run.made[0].id))!;
    expect(stm).toMatchObject({ grossPaise: 70_000, walletDuesPaise: 5_000, feesPaise: 0, netPaise: 65_000, utr: "HDFCN52026120212345" });
    expect(stm.items.map((i) => i.codPaise).sort()).toEqual([30_000, 40_000]);
    expect(await st.payoutStatement(run.made[0].id, "org_other")).toBeNull(); // another client cannot read it
    const pdf = await st.statementPdf(stm);
    expect(Buffer.from(pdf).subarray(0, 4).toString()).toBe("%PDF");
    expect((await st.statementXlsx(stm)).byteLength).toBeGreaterThan(1000);

    devOutbox.length = 0;
    const r = await re.sendRemittanceEmail(run.made[0].id);
    expect(r.status).toBe("sent");
    expect(devOutbox[0].to).toBe("owner@ganga.test");
    expect(devOutbox[0].subject).toContain("₹650.00");
    expect(devOutbox[0].text).toContain("HDFCN52026120212345");
    expect(devOutbox[0].attachments?.map((a) => a.filename)).toEqual([`cod-remittance-${stm.ref}.xlsx`, `cod-remittance-${stm.ref}.pdf`]);
    expect((await re.sendRemittanceEmail(run.made[0].id)).status).toBe("duplicate"); // one email per payout
    // a failed try (e.g. the provider's daily quota) is really sent again, once, on the same log line
    await db.update(schema.emailLogs).set({ status: "failed", error: "quota" }).where(eq(schema.emailLogs.dedupeKey, `cod_remittance_paid:${run.made[0].id}`));
    devOutbox.length = 0;
    expect((await re.sendRemittanceEmail(run.made[0].id)).status).toBe("sent");
    expect((await re.sendRemittanceEmail(run.made[0].id)).status).toBe("duplicate");
    expect(devOutbox).toHaveLength(1);
    expect(devOutbox[0].attachments).toHaveLength(2);

    const after = await cc.codSummary({ orgId: X, now: NOW });
    expect(after.paid).toEqual({ payouts: 1, paise: 65_000 });
    expect(after.lines.filter((l) => l.bucket === "paid").map((l) => l.payoutRef)).toEqual(["HDFCN52026120212345", "HDFCN52026120212345"]);
    expect(after.next?.day).toBe("2026-12-05");
  }, 60_000);
});
