import { readFileSync } from "node:fs";
import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Merchant ID (owner 2026-12-22): every account gets its own 6-digit number, on real Postgres (PGlite + project migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const { createCustomerAccount } = await import("@/server/auth/accounts");
const { merchantById } = await import("@/server/admin/merchant");
const { listOrderRows, parseOrderFilters } = await import("@/server/orders/view");

beforeAll(async () => { await migrate(db, { migrationsFolder: "./migrations" }); }, 90_000);

it("a new account gets a 6-digit Merchant ID that finds only this account", async () => {
  const ids: string[] = [];
  for (const n of [1, 2, 3]) {
    const u = await createCustomerAccount({ name: `Shop ${n}`, email: `m${n}@example.com`, via: "email_otp" });
    const [row] = await db.select({ id: schema.orgs.id, m: schema.orgs.merchantId }).from(schema.orgs).innerJoin(schema.users, eq(schema.users.orgId, schema.orgs.id)).where(eq(schema.users.id, u!));
    expect(row.m).toMatch(/^[1-9]\d{5}$/);
    expect(await merchantById(` ${row.m} `)).toMatchObject({ id: row.id, businessName: `Shop ${n}` });
    ids.push(row.m);
  }
  expect(new Set(ids).size).toBe(3);
  expect(await merchantById("99")).toBeNull();
  expect(await merchantById("Shop 1")).toBeNull();
  await expect(listOrderRows(null, parseOrderFilters({ q: ids[0] }))).resolves.toMatchObject({ total: 0 }); // the search itself runs
});

it("the database refuses the same number twice", async () => {
  const [o] = await db.select().from(schema.orgs).limit(1);
  await expect(db.insert(schema.orgs).values({ id: "copy", name: "x", businessName: "x", merchantId: o.merchantId })).rejects.toThrow();
});

it("the first 900,000 numbers are all different and have 6 digits", async () => {
  const r = await client.query<{ n: number; lo: number; hi: number }>("select count(distinct 100000 + (g * 387973) % 900000)::int n, min(100000 + (g * 387973) % 900000)::int lo, max(100000 + (g * 387973) % 900000)::int hi from generate_series(1::bigint, 900000) g");
  expect(r.rows[0]).toEqual({ n: 900000, lo: 100000, hi: 999999 });
});

it("accounts made before this migration get their own numbers", async () => {
  const old = new PGlite();
  await old.exec("create table orgs (id text primary key); insert into orgs select 'o' || g from generate_series(1, 83) g;");
  await old.exec(readFileSync("migrations/0128_merchant_id.sql", "utf8"));
  await old.exec(readFileSync("migrations/0128_merchant_id.sql", "utf8")); // safe to repeat
  const r = await old.query<{ n: number }>("select count(distinct merchant_id)::int n from orgs where merchant_id ~ '^[1-9][0-9]{5}$'");
  expect(r.rows[0].n).toBe(83);
  await old.exec("insert into orgs (id) values ('new')");
  await old.exec(readFileSync("migrations/rollback/0128_merchant_id.down.sql", "utf8"));
});
