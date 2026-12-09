import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const ec = await import("./early-cod");
const NOW = new Date("2026-12-05T12:00:00+05:30");
const DAY = 86_400_000;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values({ id: "pa_ec", adapter: "delhivery-b2b", category: "shipping", label: "D", mode: "live", status: "enabled", configPublic: {} });
  await db.insert(schema.orgs).values([
    { id: "org_old", name: "old", businessName: "Old Busy Co", kycStatus: "approved", createdAt: new Date(NOW.getTime() - 200 * DAY) },
    { id: "org_new", name: "new", businessName: "New Co", kycStatus: "approved", createdAt: new Date(NOW.getTime() - 30 * DAY) },
  ] as never);
  // Old Busy Co: 1,500 orders dispatched in the last 90 days (+ 1 older, + 1 cancelled booking: not counted)
  const n = 1502;
  await db.insert(schema.orders).values(Array.from({ length: n }, (_, i) => ({ id: `o${i}`, orgId: "org_old", orderNumber: `V${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 1000, status: "booked", consignee: { name: "A" } })) as never);
  await db.insert(schema.shipments).values(Array.from({ length: n }, (_, i) => ({ id: `s${i}`, orgId: "org_old", orderId: `o${i}`, providerAccountId: "pa_ec", provider: "x", carrierCode: "x", carrierName: "X", serviceName: "X", awb: `A${i}`,
    bookingStatus: i === n - 1 ? "cancelled" : "confirmed", status: "booked", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500, createdAt: new Date(NOW.getTime() - (i === n - 2 ? 120 : 10) * DAY) })) as never);
}, 60_000);

describe("Early COD only for approved accounts", () => {
  it("an account older than 3 months with 500+ orders a month on average meets the rule; a new one does not", async () => {
    expect(await ec.earlyCodVolume("org_old", NOW)).toEqual({ ageDays: 200, dispatched: 1500, avgPerMonth: 500, qualifies: true });
    const v = await ec.earlyCodVolume("org_new", NOW);
    expect(v).toEqual({ ageDays: 30, dispatched: 0, avgPerMonth: 0, qualifies: false });
    expect(ec.notEligibleText(v)).toMatch(/not eligible for Early COD yet: your account is 30 day\(s\) old \(3 months needed\) and you dispatched 0 orders a month/);
  });

  it("nobody has it until Vishwaship turns it on; meeting the rule only lets the account ask", async () => {
    const st = await ec.earlyCodState("org_old", NOW);
    expect(st).toMatchObject({ approved: false, eligible: false, sub: null });
    expect(st.reasons[0]).toMatch(/only for approved accounts/);
    // a subscription without approval (e.g. from before 5 Dec) is not honoured
    await db.insert(schema.earlyCodSubscriptions).values({ id: "ec_x", orgId: "org_old", status: "active", feeBps: 150, cycleDays: 2, termsVersion: 1 } as never);
    expect((await ec.earlyCodState("org_old", NOW)).sub).toBeNull();
    // turned on (Admin): the subscription counts and the account may subscribe
    await db.insert(schema.featureOverrides).values({ id: "fo_old", orgId: "org_old", module: "early_cod", enabled: true });
    const on = await ec.earlyCodState("org_old", NOW);
    expect(on.approved).toBe(true);
    expect(on.sub?.id).toBe("ec_x");
    expect([...(await ec.earlyCodApprovedOrgs())]).toEqual(["org_old"]);
  });

  it("is offered only to an approved account, and never to one with a Shopify store (even a disconnected one)", async () => {
    expect(await ec.earlyCodOffered("org_old")).toBe(true);
    expect(await ec.earlyCodOffered("org_never_approved")).toBe(false);
    await db.insert(schema.storeConnections).values({ id: "sc_shp", orgId: "org_old", platform: "shopify", storeUrl: "https://x.myshopify.com", credentialsEnc: "x", status: "disconnected" });
    expect(await ec.earlyCodOffered("org_old")).toBe(false);
  });
});
