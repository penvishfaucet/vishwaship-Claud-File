-- Phase 3, easy daily work for clients (docs/portal/01-plan.md, section 2.5).
-- Additive only: five nullable columns on tickets and two new tables. No existing column changes type or meaning.
-- Rollback: migrations/rollback/0086_client_daily_work.down.sql (documented, never run automatically).

ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "team" text;
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "priority" text;
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "sla_due_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "first_response_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "assigned_to" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tickets_team_sla" ON "tickets" ("team", "sla_due_at");
--> statement-breakpoint
-- First-run checklist of a client account, linked to the Sales handoff (who brought the client in, and their note).
CREATE TABLE IF NOT EXISTS "client_checklists" (
	"org_id" text PRIMARY KEY NOT NULL,
	"sales_user_id" text,
	"handoff_note" text,
	"handed_off_at" timestamp with time zone,
	"handed_off_by" text,
	"dismissed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- One row per reminder already shown to a client (low wallet, NDR deadline): the same reminder is never sent twice.
CREATE TABLE IF NOT EXISTS "client_reminders" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"kind" text NOT NULL,
	"ref" text DEFAULT '' NOT NULL,
	"day" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_reminders_once" ON "client_reminders" ("org_id", "kind", "ref", "day");
