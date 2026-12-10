-- Sales360 phase 6: Meta ad spend per campaign per day (for cost per lead / qualified / customer) and the log of CRM
-- events sent back to Meta (Conversions API for CRM: lead ID + stage only, no personal data). Additive only.
-- Rollback: migrations/rollback/0096_sales360_reports.down.sql
CREATE TABLE IF NOT EXISTS "meta_campaign_spend" (
  "id" text PRIMARY KEY NOT NULL,
  "day" text NOT NULL,
  "campaign_id" text NOT NULL,
  "campaign_name" text NOT NULL DEFAULT '',
  "spend_paise" bigint NOT NULL DEFAULT 0,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meta_campaign_spend_day" ON "meta_campaign_spend" ("day", "campaign_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_capi_events" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text NOT NULL,
  "event" text NOT NULL,
  "status" text NOT NULL DEFAULT 'sent',
  "error" text,
  "attempts" integer NOT NULL DEFAULT 1,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meta_capi_events_lead_event" ON "meta_capi_events" ("lead_id", "event");
