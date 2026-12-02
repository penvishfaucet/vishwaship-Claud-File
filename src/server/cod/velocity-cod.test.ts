import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

/** A fake Velocity Finance API: AWB1 remitted with UTR, AWB2 delivered but not yet remitted. */
const asked: string[][] = [];
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: RequestInit & { allowedHosts?: string[] }) => {
    expect(new URL(url).host).toBe("shazam.velocity.in");
    expect(init.allowedHosts).toEqual(["shazam.velocity.in"]);
    const body = JSON.parse(String(init.body)) as { awbs: string[] };
    asked.push(body.awbs);
    return new Response(JSON.stringify({ data: body.awbs.map((a) => a === "VAWB1"
      ? { tracking_number: a, delivery_date: "2026-11-25", cod_amount: 499.0, remittance_date: "2026-12-01", utr_no: "UTRV1" }
      : { tracking_number: a, delivery_date: "2026-11-30", cod_amount: 250.0, remittance_date: "2026-12-08", utr_no: null }) }), { status: 200 });
  },
}));

const { encryptJson } = await import("@/server/security/crypto");
const vc = await import("./velocity-cod");
const cc = await import("./center");
const O = "org_vc";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: O, name: O, businessName: "Velocity COD Co" });
  await db.insert(schema.wallets).values({ id: `w_${O}`, orgId: O, postedPaise: 0 });
  await db.insert(schema.providerAccounts).values({ id: "pa_vl", adapter: "velocity", category: "shipping", label: "Velocity B2C", mode: "live", status: "enabled", configPublic: { service: "B2C" }, secretsEnc: encryptJson({ live: { apiKey: "KEY" } }) });
  const ship = async (n: number, awb: string, cod: number, pay = "cod") => {
    await db.insert(schema.orders).values({ id: `o_vc${n}`, orgId: O, orderNumber: `VSV${n}`, mode: "B2C", paymentType: pay, codAmountPaise: cod, declaredValuePaise: cod || 10_000, status: "booked", consignee: { name: "A", city: "Pune", state: "MH" } });
    await db.insert(schema.shipments).values({ id: `s_vc${n}`, orgId: O, orderId: `o_vc${n}`, providerAccountId: "pa_vl", provider: "velocity", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Delhivery Standard", awb,
      bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 8_000, costPaise: 7_000, chargeableWeightGrams: 500, deliveredAt: new Date("2026-11-25T12:00:00+05:30") });
  };
  await ship(1, "VAWB1", 49_900);
  await ship(2, "VAWB2", 25_000);
  await ship(3, "VAWB3", 0, "prepaid"); // prepaid: never asked
});

describe("Velocity COD from the COD remittance API", () => {
  it("asks only about delivered COD shipments without a receipt; records the remitted one (matched), not the pending one", async () => {
    const r = await vc.syncVelocityCod();
    expect(r).toMatchObject({ ok: true, asked: 2, remitted: 1, matched: 1, flagged: 0 });
    expect(asked.flat().sort()).toEqual(["VAWB1", "VAWB2"]);
    const rec = await db.select().from(schema.codReceipts);
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ awb: "VAWB1", amountPaise: 49_900, expectedPaise: 49_900, utr: "UTRV1", status: "matched", shipmentId: "s_vc1" });
    // the COD Center sees the courier has paid VAWB1; VAWB2 still waits for the courier
    const lines = await cc.codLines({ orgId: O, now: new Date("2026-12-03T12:00:00+05:30") });
    const b = Object.fromEntries(lines.map((l) => [l.awb, l.bucket]));
    expect(b.VAWB2).toBe("awaiting_courier");
    expect(b.VAWB1).not.toBe("awaiting_courier");
  });
  it("a second run asks only about what is still unpaid", async () => {
    asked.length = 0;
    const r = await vc.syncVelocityCod();
    expect(r).toMatchObject({ ok: true, asked: 1, remitted: 0 });
    expect(asked.flat()).toEqual(["VAWB2"]);
  });
});
