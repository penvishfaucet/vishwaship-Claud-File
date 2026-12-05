import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const O = "org_uo";
const ship = async (n: number, cod: number) => {
  await db.insert(schema.orders).values({ id: `o_uo${n}`, orgId: O, orderNumber: `VSU${n}`, mode: "B2C", paymentType: "cod", codAmountPaise: cod, declaredValuePaise: cod, status: "booked", consignee: { name: "A", city: "Pune", state: "MH" } });
  await db.insert(schema.shipments).values({ id: `s_uo${n}`, orgId: O, orderId: `o_uo${n}`, providerAccountId: "pa_uo", provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: `AWBUO${n}00`,
    bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 8_000, costPaise: 7_000, chargeableWeightGrams: 500, deliveredAt: new Date("2026-11-30T12:00:00+05:30") });
};
const receipt = (n: number, importId: string) => db.insert(schema.codReceipts).values({ id: `crc_uo${n}`, awb: `AWBUO${n}00`, shipmentId: `s_uo${n}`, orgId: O, amountPaise: 100_000, expectedPaise: 100_000, status: "matched", importId });

/** Migration 0072's clean-up, run on data shaped like production on 2026-12-05. */
describe("0072: COD received only from files staff upload", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./migrations" });
    await db.insert(schema.orgs).values({ id: O, name: O, businessName: "Upload Only Co" });
    await db.insert(schema.providerAccounts).values({ id: "pa_uo", adapter: "shipmozo", category: "shipping", label: "Shipmozo", mode: "live", status: "enabled", configPublic: {} });
    for (const n of [1, 2, 3, 4]) await ship(n, 100_000);
    await db.insert(schema.users).values({ id: "u_staff", kind: "staff", name: "Finance" });
    await db.insert(schema.codReceiptImports).values([
      { id: "cri_auto", source: "courier_file", fileName: "Shipmozo panel (auto) 2026-12-05", rows: 3, matched: 3, flagged: 0, totalPaise: 300_000, createdBy: null },
      { id: "cri_staff", source: "courier_file", fileName: "R2839782026120400000.csv", rows: 1, matched: 1, flagged: 0, totalPaise: 100_000, createdBy: "u_staff" },
      { id: "cri_auto_empty", source: "courier_file", fileName: "Velocity COD remittance API", rows: 0, matched: 0, flagged: 0, totalPaise: 0, createdBy: null },
    ]);
    await receipt(1, "cri_auto");  // automatic, not paid out → removed
    await receipt(2, "cri_auto");  // automatic, already inside a payout → kept (money already handled)
    await receipt(3, "cri_staff"); // uploaded by staff → kept
    await db.insert(schema.codRemittances).values({ id: "rem_uo", orgId: O, cycleDate: new Date(), expectedPayoutAt: new Date(), grossPaise: 100_000, netPaise: 100_000, status: "paid", reference: "UTR1" });
    await db.insert(schema.codRemittanceItems).values({ remittanceId: "rem_uo", shipmentId: "s_uo2", codPaise: 100_000 });
    // run the clean-up statements of 0072 again, now that there is data (the migration itself ran on an empty db)
    const stmts = readFileSync("migrations/0072_cod_upload_only.sql", "utf8").split("--> statement-breakpoint").filter((x) => /DELETE/i.test(x));
    expect(stmts).toHaveLength(2);
    for (const q of stmts) await db.execute(sql.raw(q));
  }, 60_000);

  it("removes automatic receipts not yet paid out, keeps staff uploads and paid-out ones", async () => {
    const left = (await db.select().from(schema.codReceipts)).map((r) => r.id).sort();
    expect(left).toEqual(["crc_uo2", "crc_uo3"]);
  });

  it("drops automatic imports with nothing left, keeps the rest", async () => {
    const imps = (await db.select().from(schema.codReceiptImports)).map((i) => i.id).sort();
    expect(imps).toEqual(["cri_auto", "cri_staff"]);
  });
});
