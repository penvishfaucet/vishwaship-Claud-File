import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
beforeAll(async () => { await migrate(db, { migrationsFolder: "./migrations" }); }, 120_000);

describe("portal migrations 0083–0084", () => {
  it("create the fixed departments, roles and pre-joining documents", async () => {
    expect((await db.select().from(schema.departments)).map((d) => d.key).sort()).toEqual(["finance", "hr", "marketing", "sales"]);
    expect((await db.select().from(schema.teamRoles)).length).toBe(8);
    expect((await db.select().from(schema.kycRequirements)).length).toBe(7);
  });

  it("audit log accepts before / after / reason and can never be changed or deleted", async () => {
    await db.insert(schema.auditLog).values({ id: "aud_1", actorKind: "staff", action: "x", before: { a: 1 }, after: { a: 2 }, reason: "test" });
    await expect(db.execute(sql`update audit_log set action = 'y' where id = 'aud_1'`)).rejects.toThrow(/append-only/);
    await expect(db.execute(sql`delete from audit_log where id = 'aud_1'`)).rejects.toThrow(/append-only/);
    expect((await db.select().from(schema.auditLog)).filter((r) => r.id === "aud_1").length).toBe(1);
  });

  it("every portal table in the schema file exists with the same columns", async () => {
    const team = await import("@/server/db/schema-team");
    for (const t of Object.values(team)) await db.select().from(t as never).limit(1);
  });
});
