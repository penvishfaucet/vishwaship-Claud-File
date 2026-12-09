/**
 * Phase 3 client daily-work tables (migration 0086). Re-exported from ./schema. No imports from ./schema (circular).
 */
import { sql } from "drizzle-orm";
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const ts = (n: string) => timestamp(n, { withTimezone: true });

/** First-run checklist of a client account, linked to the Sales handoff record. */
export const clientChecklists = pgTable("client_checklists", {
  orgId: text("org_id").primaryKey(),
  salesUserId: text("sales_user_id"),
  handoffNote: text("handoff_note"),
  handedOffAt: ts("handed_off_at"),
  handedOffBy: text("handed_off_by"),
  dismissedAt: ts("dismissed_at"),
  completedAt: ts("completed_at"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
});

/** Reminders already shown to a client (low wallet, NDR deadline). The unique index makes each one once only. */
export const clientReminders = pgTable("client_reminders", {
  id: text("id").primaryKey(),
  orgId: text("org_id").notNull(),
  kind: text("kind").notNull(),
  ref: text("ref").notNull().default(""),
  day: text("day").notNull(),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("client_reminders_once").on(t.orgId, t.kind, t.ref, t.day)]);
