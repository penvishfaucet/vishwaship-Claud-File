-- Sales360 phase 4: quotations as customised rate links on the team portal's sales_quotes, and the sales calendar.
-- Additive only. Rollback: migrations/rollback/0094_sales360_calendar_quotes.down.sql
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "link_id" text;
--> statement-breakpoint
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "plan" text;
--> statement-breakpoint
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "origin" text;
--> statement-breakpoint
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "adj_bps" integer;
--> statement-breakpoint
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "cover_bps" integer;
--> statement-breakpoint
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "approved_by" text;
--> statement-breakpoint
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "approved_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "sales_quotes" ADD COLUMN IF NOT EXISTS "decision_note" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_quotes_status_idx" ON "sales_quotes" ("status", "valid_until");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_events" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text,
  "user_id" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'call',
  "title" text NOT NULL,
  "starts_at" timestamp with time zone NOT NULL,
  "ends_at" timestamp with time zone,
  "note" text,
  "status" text NOT NULL DEFAULT 'planned',
  "reminded_at" timestamp with time zone,
  "created_by" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_events_user_start" ON "crm_events" ("user_id", "starts_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_events_lead" ON "crm_events" ("lead_id");
