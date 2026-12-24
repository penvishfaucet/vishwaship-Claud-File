import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/server/db/schema";

const pg = new PGlite();
const db = drizzle(pg, { schema });
const mk = (id: string, orgId: string | null, provider: string, bps: number) => ({ id, orgId, provider, bps, version: 1, effectiveFrom: new Date(0) });

describe("migration 0134: Delhivery B2C Direct at 20%", () => {
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./migrations" });
    await db.insert(schema.orgs).values(["listed", "hand", "flatpct", "plain"].map((id) => ({ id, name: id, businessName: id })));
    await db.insert(schema.priceLists).values({ id: "pl_x", name: "Smart", margins: { "*": 900, delhivery_b2c: 900, velocity: 400 } });
    await db.insert(schema.orgSettings).values([{ orgId: "listed", key: "price_list", value: { id: "pl_x" } }, { orgId: "hand", key: "price_list", value: { id: "pl_x" } }]);
    await db.insert(schema.markupRules).values([
      mk("a1", "listed", "velocity", 400), mk("a2", "listed", "delhivery_b2c", 900), mk("a3", "listed", "delhivery_b2b", 900),
      mk("b1", "hand", "velocity", 400), mk("b2", "hand", "delhivery_b2c", 700), mk("c1", "flatpct", "*", 1200),
    ]);
    for (const q of readFileSync("migrations/0134_delhivery_b2c_direct_margin.sql", "utf8").split("--> statement-breakpoint")) await pg.exec(q);
  }, 60_000);

  it("moves the default, the lists and the accounts that follow a list; hand-set margins and other couriers stay", async () => {
    const live = (await db.select().from(schema.markupRules)).filter((r) => !r.clearedAt);
    const of = (org: string | null, p: string) => live.filter((r) => r.orgId === org && r.provider === p).map((r) => r.bps);
    expect(of(null, "delhivery_b2c")).toEqual([2000]);
    expect(of(null, "delhivery_b2b")).toEqual([1000]);
    expect(of("listed", "delhivery_b2c")).toEqual([2000]);
    expect(of("listed", "delhivery_b2b")).toEqual([900]);
    expect(of("hand", "delhivery_b2c")).toEqual([700]);
    expect(of("flatpct", "*")).toEqual([1200]);
    expect(live.filter((r) => ["flatpct", "plain"].includes(r.orgId ?? "")).length).toBe(1);
    expect((await db.select().from(schema.priceLists)).find((l) => l.id === "pl_x")!.margins).toEqual({ "*": 900, delhivery_b2c: 2000, velocity: 400 });
  });
});
