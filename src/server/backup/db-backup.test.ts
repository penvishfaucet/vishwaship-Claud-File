import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Owner 2026-12-09: Neon's free plan only goes back 6 hours, so a nightly encrypted copy goes to the private bucket.
// A backup that cannot be put back is worth nothing: this checks the full circle, and that the file is unreadable as stored.
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const store = new Map<string, Buffer>();
vi.mock("@/server/storage", () => ({
  putBlob: async (k: string, d: Buffer) => { store.set(k, d); },
  blobSize: async (k: string) => store.get(k)?.length ?? null,
  getBlob: async (k: string) => { const d = store.get(k); if (!d) throw new Error("No such file in storage"); return d; },
  deleteBlob: async (k: string) => { store.delete(k); },
}));

const { backupKey, backupStatus, dumpDatabase, readDump, restoreDatabase, runDailyBackup } = await import("./db-backup");

const consignee = { name: "Asha \"Quote\"\nNew line", phone: "9000000001", note: "₹ हिंदी" };
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org_b", name: "B", businessName: "B Traders" });
  for (let i = 0; i < 3; i++) await db.insert(schema.orders).values({ id: `o_${i}`, orgId: "org_b", orderNumber: `N${i}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 123456789012, consignee, status: "booked" });
});

describe("database backup", () => {
  it("stores nothing readable, and reads back every row", async () => {
    const { data, info } = await dumpDatabase();
    expect(info.rows).toBeGreaterThanOrEqual(4);
    expect(data.includes(Buffer.from("B Traders"))).toBe(false);
    expect(data.includes(Buffer.from("9000000001"))).toBe(false);
    const dump = readDump(data);
    expect(dump.tables.get("orders")).toHaveLength(3);
    expect(dump.tables.get("orgs")).toHaveLength(1);
    expect(() => readDump(Buffer.concat([data.subarray(0, 40), Buffer.from([data[40] ^ 1]), data.subarray(41)]))).toThrow();
  });

  it("restore brings back deleted and changed data exactly", async () => {
    const { data } = await dumpDatabase();
    const before = await db.select().from(schema.orders).orderBy(schema.orders.id);
    await db.delete(schema.orders).where(eq(schema.orders.id, "o_1"));
    await db.update(schema.orders).set({ status: "cancelled", declaredValuePaise: 1 }).where(eq(schema.orders.id, "o_2"));
    await db.insert(schema.orgs).values({ id: "org_later", name: "Later", businessName: "Added after the backup" });
    const r = await restoreDatabase(data);
    expect(r.rows).toBeGreaterThanOrEqual(4);
    expect(await db.select().from(schema.orders).orderBy(schema.orders.id)).toEqual(before);
    expect((await db.select().from(schema.orgs)).map((o) => o.id)).toEqual(["org_b"]);
  });

  it("one backup a day, old copies removed, status lists the days", async () => {
    const now = new Date("2026-12-09T21:00:00Z"); // 02:30 on the 10th in India
    store.set(backupKey("2026-11-05"), Buffer.from("old"));
    store.set(backupKey("2026-11-20"), Buffer.from("recent"));
    const first = await runDailyBackup(now);
    expect(first.status).toBe("made");
    expect(first.day).toBe("2026-12-10");
    expect((await runDailyBackup(now)).status).toBe("exists");
    expect(store.has(backupKey("2026-11-05"))).toBe(false);
    expect(store.has(backupKey("2026-11-20"))).toBe(true);
    const st = await backupStatus(3, now);
    expect(st.map((s) => s.day)).toEqual(["2026-12-10", "2026-12-09", "2026-12-08"]);
    expect(st[0].bytes).toBeGreaterThan(100);
    expect(st[1].bytes).toBeNull();
  });
});
