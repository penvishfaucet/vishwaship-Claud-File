import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Amazon buyer details removed within 30 days of delivery, and never written to a backup.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const { purgeAmazonBuyerData } = await import("./amazon-data");
const { dumpDatabase, readDump } = await import("@/server/backup/db-backup");

const now = new Date("2026-12-25T00:00:00Z");
const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
const consignee = { name: "Sunita Buyer", mobile: "9812345678", altMobile: "9812345679", line1: "House 77", pincode: "110001", city: "Delhi", state: "Delhi" };
async function order(id: string, o: { store?: string | null; source?: string; created: number; status?: string; delivered?: number; seen?: number }) {
  await db.insert(schema.orders).values({ id, orgId: "o1", orderNumber: id, source: o.source ?? "amazon", externalStoreId: o.store === undefined ? "st" : o.store, externalOrderId: id, status: "booked", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 100, consignee, buyerGstin: "07AAAAA0000A1Z5", meta: { altMobile: "9812345679", referenceId: "R1" }, createdAt: ago(o.created) });
  if (!o.status) return;
  await db.insert(schema.shipments).values({ id: `s_${id}`, orgId: "o1", orderId: id, providerAccountId: "p", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "S", bookingStatus: "confirmed", status: o.status, quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500, createdAt: ago(o.created), deliveredAt: o.delivered === undefined ? null : ago(o.delivered), lastEventAt: o.seen === undefined ? null : ago(o.seen) });
}
const get = async (id: string) => (await db.select().from(schema.orders).where(eq(schema.orders.id, id)))[0];
const gone = async (id: string) => (await get(id)).consignee as { name: string };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "o1", name: "O", businessName: "O" });
  await order("old", { created: 40, status: "delivered", delivered: 26, seen: 1 });
  await order("fresh", { created: 40, status: "delivered", delivered: 20 });
  await order("moving", { created: 40, status: "in_transit", seen: 30 });
  await order("stuck", { created: 90, status: "in_transit", seen: 61 });
  await order("returned", { created: 60, status: "rto_delivered", seen: 26 });
  await order("unbooked", { created: 26 });
  await order("file", { created: 90, store: null, status: "delivered", delivered: 80 });
  await order("shop", { created: 90, source: "shopify", status: "delivered", delivered: 80 });
  await db.insert(schema.ndrCases).values({ id: "n1", orgId: "o1", shipmentId: "s_old", kind: "ndr", requestPayload: { mobile: "9812345678", line1: "House 77", date: "2026-12-01" } });
  await db.insert(schema.emailLogs).values({ id: "e1", event: "x", dedupeKey: "x:sunita@x.test", shipmentId: "s_old", toEmail: "sunita@x.test", toKind: "recipient", senderEmail: "a@x.test", subject: "Hi", vars: { name: "Sunita Buyer" } });
}, 120_000);

it("a backup holds no buyer details of Amazon API orders, and all of the others", async () => {
  const { tables } = readDump((await dumpDatabase(now)).data);
  const row = (id: string) => tables.get("orders")!.map((l) => JSON.parse(l)).find((r) => r.id === id);
  expect(JSON.stringify(row("moving"))).not.toMatch(/Sunita|98123|House 77|07AAAAA/);
  expect(row("moving").consignee.pincode).toBe("110001");
  expect(row("shop").consignee).toEqual(consignee);
  expect(row("file").consignee).toEqual(consignee);
  expect([...tables.get("ndr_cases")!, ...tables.get("email_logs")!].join()).not.toMatch(/Sunita|sunita|98123|House 77/);
});

it("removes them 25 days after delivery; running shipments and other sources stay", async () => {
  expect(await purgeAmazonBuyerData(now)).toBe(4);
  for (const id of ["old", "stuck", "returned", "unbooked"]) expect((await gone(id)).name).toBe("Removed");
  for (const id of ["fresh", "moving", "file", "shop"]) expect((await get(id)).consignee).toEqual(consignee);
  const o = await get("old");
  expect(o.consignee).toMatchObject({ pincode: "110001", city: "Delhi", mobile: "", line1: "" });
  expect([o.buyerGstin, o.meta, o.externalOrderId]).toEqual([null, { referenceId: "R1" }, "old"]);
  expect((await db.select().from(schema.ndrCases))[0].requestPayload).toEqual({ date: "2026-12-01" });
  expect((await db.select().from(schema.emailLogs))[0]).toMatchObject({ toEmail: "removed", vars: {}, dedupeKey: null });
  expect(await purgeAmazonBuyerData(now)).toBe(0);
});
