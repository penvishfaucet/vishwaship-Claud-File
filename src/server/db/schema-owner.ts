/**
 * Phase 5 tables (migration 0088). Re-exported from ./schema. No imports from ./schema (circular).
 */
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

const ts = (n: string) => timestamp(n, { withTimezone: true });

/** One row per download from the team portal (also when it was refused because of the daily limit). */
export const exportLog = pgTable("export_log", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  kind: text("kind").notNull(),
  filters: jsonb("filters").$type<Record<string, string>>().notNull().default({}),
  rowCount: integer("row_count").notNull().default(0),
  truncated: boolean("truncated").notNull().default(false),
  outcome: text("outcome").notNull().default("downloaded"), // downloaded | refused_limit
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("export_log_user_idx").on(t.userId, t.createdAt), index("export_log_created_idx").on(t.createdAt)]);

/** One row each time the owner removes personal data that is past its keeping period. */
export const retentionRuns = pgTable("retention_runs", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // candidates
  cutoffDay: text("cutoff_day").notNull(),
  counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
  reason: text("reason").notNull(),
  runBy: text("run_by").notNull(),
  createdAt: ts("created_at").notNull().default(sql`now()`),
});
