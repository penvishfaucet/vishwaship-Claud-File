import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

describe("0091 Sales360 migration", () => {
  it("backfills old leads, and the rollback removes only what it added (leads, notes, lost reason stay)", async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: "./migrations" });
    // an old-style lead written without the new columns gets the defaults + a number
    await client.exec(`INSERT INTO crm_leads (id, name, status, temperature, lost_reason) VALUES ('old1', 'Old', 'not_interested', 'hot', 'price')`);
    const r = await client.query<{ lead_no: number; stage: string; quality: string }>(`SELECT lead_no, stage, quality FROM crm_leads WHERE id = 'old1'`);
    expect(r.rows[0].lead_no).toBeGreaterThanOrEqual(1001);
    // re-run the backfill statement the way the migration does for rows that existed before it
    const sql = readFileSync("migrations/0091_sales360_core.sql", "utf8").split("--> statement-breakpoint").find((s) => s.includes(`"stage" = CASE "status"`))!;
    await client.exec(sql);
    const b = await client.query<{ stage: string; quality: string; lost_reason: string }>(`SELECT stage, quality, lost_reason FROM crm_leads WHERE id = 'old1'`);
    expect(b.rows[0]).toEqual({ stage: "lost", quality: "hot", lost_reason: "price" });
    await client.exec(readFileSync("migrations/rollback/0091_sales360_core.down.sql", "utf8"));
    const cols = (await client.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'crm_leads'`)).rows.map((c) => c.column_name);
    expect(cols).not.toContain("stage");
    expect(cols).not.toContain("lead_no");
    expect(cols).toContain("lost_reason");
    expect(cols).toContain("status");
    expect((await client.query(`SELECT 1 FROM crm_leads WHERE id = 'old1'`)).rows).toHaveLength(1);
    expect((await client.query(`SELECT to_regclass('crm_lead_assignments') AS t`)).rows[0]).toEqual({ t: null });
  });
  it("0092 rollback removes the Meta log and attribution columns only", async () => {
    const client = new PGlite();
    await migrate(drizzle(client, { schema }), { migrationsFolder: "./migrations" });
    await client.exec(`INSERT INTO crm_leads (id, name, campaign, meta_campaign_id) VALUES ('m1', 'M', 'D2C', '99')`);
    await client.exec(readFileSync("migrations/rollback/0092_sales360_meta.down.sql", "utf8"));
    const cols = (await client.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'crm_leads'`)).rows.map((c) => c.column_name);
    expect(cols).not.toContain("meta_campaign_id");
    expect(cols).toContain("campaign");
    expect(cols).toContain("stage");
    expect((await client.query(`SELECT campaign FROM crm_leads WHERE id = 'm1'`)).rows).toEqual([{ campaign: "D2C" }]);
    expect((await client.query(`SELECT to_regclass('meta_lead_events') AS t`)).rows[0]).toEqual({ t: null });
  });
  it("0093 rollback removes the automation log and STOP marks only", async () => {
    const client = new PGlite();
    await migrate(drizzle(client, { schema }), { migrationsFolder: "./migrations" });
    await client.exec(`INSERT INTO crm_leads (id, name, wa_opt_out_at) VALUES ('s1', 'S', now())`);
    await client.exec(readFileSync("migrations/rollback/0093_sales360_automation.down.sql", "utf8"));
    const cols = (await client.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'crm_leads'`)).rows.map((c) => c.column_name);
    expect(cols).not.toContain("wa_opt_out_at");
    expect(cols).toContain("meta_campaign_id");
    expect((await client.query(`SELECT 1 FROM crm_leads WHERE id = 's1'`)).rows).toHaveLength(1);
    expect((await client.query(`SELECT to_regclass('crm_automation_runs') AS t`)).rows[0]).toEqual({ t: null });
  });
  it("0094 + 0095 rollbacks remove the calendar, targets and quote link columns; quotes themselves stay", async () => {
    const client = new PGlite();
    await migrate(drizzle(client, { schema }), { migrationsFolder: "./migrations" });
    await client.exec(`INSERT INTO sales_quotes (id, number, lead_id, title, plan, link_id) VALUES ('q1', 'Q-1', 'l1', 'Rates', 'zone', 'x')`);
    await client.exec(readFileSync("migrations/rollback/0095_sales360_targets.down.sql", "utf8"));
    await client.exec(readFileSync("migrations/rollback/0094_sales360_calendar_quotes.down.sql", "utf8"));
    const cols = (await client.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'sales_quotes'`)).rows.map((c) => c.column_name);
    expect(cols).not.toContain("link_id");
    expect(cols).toContain("offer_text");
    expect((await client.query(`SELECT number FROM sales_quotes`)).rows).toEqual([{ number: "Q-1" }]);
    expect((await client.query(`SELECT to_regclass('crm_events') AS e, to_regclass('sales_targets') AS t`)).rows[0]).toEqual({ e: null, t: null });
  });
  it("0096 rollback removes the campaign spend and Conversions API log only", async () => {
    const client = new PGlite();
    await migrate(drizzle(client, { schema }), { migrationsFolder: "./migrations" });
    await client.exec(`INSERT INTO meta_campaign_spend (id, day, campaign_id, spend_paise) VALUES ('m1', '2026-12-01', 'c1', 100)`);
    await client.exec(readFileSync("migrations/rollback/0096_sales360_reports.down.sql", "utf8"));
    expect((await client.query(`SELECT to_regclass('meta_campaign_spend') AS s, to_regclass('meta_capi_events') AS c, to_regclass('crm_leads') AS l`)).rows[0]).toEqual({ s: null, c: null, l: "crm_leads" });
  });
});

describe("0097 six sales steps", () => {
  it("maps every old stage, close reason and quality; keeps the old values; the rollback restores them", async () => {
    const client = new PGlite();
    await migrate(drizzle(client, { schema }), { migrationsFolder: "./migrations" });
    // put rows back to the old 14-stage values, then re-run the mapping the way 0097 did for rows that existed before it
    const old: Array<[string, string, string | null, string, string]> = [
      // id, old stage, old lost reason, old quality, expected new stage
      ["a", "assigned", null, "unrated", "new"], ["b", "attempted", null, "unrated", "new"], ["c", "contacted", null, "potential", "new"],
      ["d", "qualified", null, "hot", "potential"], ["e", "requirement", null, "unrated", "potential"], ["f", "quotation", null, "unrated", "follow_up"],
      ["g", "negotiation", null, "unrated", "follow_up"], ["h", "signup_sent", null, "unrated", "interested"], ["i", "registered", null, "unrated", "interested"],
      ["j", "kyc_pending", null, "unrated", "interested"], ["k", "activated", null, "unrated", "recharge_pending"], ["l", "converted", null, "hot", "converted"],
      ["m", "lost", "price", "unrated", "closed"], ["n", "lost", "no_response", "cold", "closed"], ["o", "lost", "other", "junk", "closed"], ["p", "lost", "invalid", "unrated", "closed"],
    ];
    for (const [id, st, lr, q] of old) await client.query(`INSERT INTO crm_leads (id, name, stage, lost_reason, quality) VALUES ($1, $1, $2, $3, $4)`, [id, st, lr, q]);
    const stmts = readFileSync("migrations/0097_sales360_six_steps.sql", "utf8").split("--> statement-breakpoint").filter((s) => /^\s*UPDATE/m.test(s));
    await client.exec(`UPDATE crm_leads SET stage_v1 = NULL`);
    for (const s of stmts) await client.exec(s);
    const got = Object.fromEntries((await client.query<{ id: string; stage: string; lost_reason: string | null; quality: string; stage_v1: string }>(`SELECT id, stage, lost_reason, quality, stage_v1 FROM crm_leads`)).rows.map((r) => [r.id, r]));
    for (const [id, st, , , want] of old) { expect(got[id].stage).toBe(want); expect(got[id].stage_v1).toBe(st); }
    expect([got.m.lost_reason, got.n.lost_reason, got.o.lost_reason, got.p.lost_reason]).toEqual(["not_interested", "other", "junk", "invalid"]);
    expect([got.c.quality, got.o.quality, got.d.quality]).toEqual(["warm", "unrated", "hot"]);
    await client.exec(readFileSync("migrations/rollback/0097_sales360_six_steps.down.sql", "utf8"));
    const back = Object.fromEntries((await client.query<{ id: string; stage: string; lost_reason: string | null; quality: string }>(`SELECT id, stage, lost_reason, quality FROM crm_leads`)).rows.map((r) => [r.id, r]));
    for (const [id, st, lr, q] of old) expect(back[id]).toEqual({ id, stage: st, lost_reason: lr, quality: q });
    const cols = (await client.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'crm_leads'`)).rows.map((c) => c.column_name);
    expect(cols).not.toContain("business_type");
    expect(cols).toContain("stage");
  });
});
