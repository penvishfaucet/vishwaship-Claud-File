import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

/** Phase 3 migration 0086: applies on top of everything, and its documented rollback removes only what it added. */
vi.setConfig({ testTimeout: 120_000 });
describe("migration 0086 (client daily work)", () => {
  it("adds the ticket columns and two tables; the rollback takes exactly those away and leaves tickets intact", async () => {
    const client = new PGlite();
    await migrate(drizzle(client), { migrationsFolder: "./migrations" });
    const cols = async (t: string) => (await client.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = '${t}'`)).rows.map((r) => r.column_name);
    const tables = async () => (await client.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.table_name);
    const added = ["team", "priority", "sla_due_at", "first_response_at", "assigned_to"];
    expect(await cols("tickets")).toEqual(expect.arrayContaining(added));
    expect(await tables()).toEqual(expect.arrayContaining(["client_checklists", "client_reminders"]));
    const before = (await cols("tickets")).filter((c) => !added.includes(c)).sort();
    const tablesBefore = (await tables()).filter((t) => t !== "client_checklists" && t !== "client_reminders").sort();

    await client.exec(readFileSync("./migrations/rollback/0086_client_daily_work.down.sql", "utf8"));
    expect((await cols("tickets")).sort()).toEqual(before);
    expect((await tables()).sort()).toEqual(tablesBefore);
  });
});
