import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const { apologyFor, apologySeen } = await import("./apology");
const NOW = new Date("2026-12-23T05:00:00Z");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "quickpost", category: "shipping", label: "QP", status: "enabled" });
  for (const [id, provider, at, status] of [["hit", "quickpost", "2026-12-21", "in_transit"], ["other", "shipmozo", "2026-12-21", "in_transit"], ["later", "quickpost", "2026-12-23", "in_transit"], ["waiting", "quickpost", "2026-12-21", "pickup_pending"], ["gone", "quickpost", "2026-12-20", "cancelled"]] as const) {
    await db.insert(schema.orgs).values({ id, name: id, businessName: id });
    await db.insert(schema.orders).values({ id: `o_${id}`, orgId: id, orderNumber: id, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
    await db.insert(schema.shipments).values({ id: `s_${id}`, orgId: id, orderId: `o_${id}`, providerAccountId: "pa", provider, carrierCode: "c", carrierName: "C", serviceName: "S", awb: `A${id}`, providerOrderRef: id, bookingStatus: "confirmed", status, quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500, createdAt: new Date(`${at}T04:00:00Z`) });
    await db.insert(schema.shipmentEvents).values({ id: `e_${id}`, shipmentId: `s_${id}`, dedupeKey: id, status: status === "cancelled" ? "in_transit" : status, occurredAt: new Date(`${at}T04:30:00Z`), source: "poll" });
  }
  await db.insert(schema.users).values([
    { id: "u1", orgId: "hit", email: "a@b.test", name: "A", kind: "customer" },
    { id: "u2", orgId: "hit", email: "b@b.test", name: "B", kind: "customer" },
  ]);
});

it("only customers who had the problem, one time per account, never in the staff view", async () => {
  const f = (id: string, staff = false, now = NOW) => apologyFor(id, staff, now);
  expect([await f("hit"), await f("other"), await f("later"), await f("waiting"), await f("gone")]).toEqual([true, false, false, false, false]);
  expect([await f("hit", true), await f("hit", false, new Date("2027-02-01"))]).toEqual([false, false]);
  // closed by one login while it was still saved per login: the whole account is done
  await db.update(schema.users).set({ prefs: { apologyStatus202612: "2026-12-22T18:00:00Z" } }).where(eq(schema.users.id, "u2"));
  expect(await f("hit")).toBe(false);
  await db.update(schema.users).set({ prefs: {} }).where(eq(schema.users.id, "u2"));
  expect(await f("hit")).toBe(true);
  await apologySeen("hit", "u1");
  await apologySeen("hit", "u2"); // a second call changes nothing
  expect(await f("hit")).toBe(false);
});
