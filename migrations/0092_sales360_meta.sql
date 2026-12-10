-- Sales360 phase 2: full Meta Lead Ads attribution on each lead, an ingestion log (webhook / poll / retry) and the
-- SLA escalation mark. Additive only. Rollback: migrations/rollback/0092_sales360_meta.down.sql
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_campaign_id" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_adset_id" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_adset_name" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_ad_id" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_form_id" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_form_name" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_platform" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_is_organic" boolean;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "meta_created_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "sla_escalated_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_meta_campaign" ON "crm_leads" ("meta_campaign_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta_lead_events" (
  "id" text PRIMARY KEY NOT NULL,
  "meta_lead_id" text NOT NULL,
  "via" text NOT NULL DEFAULT 'webhook',
  "status" text NOT NULL DEFAULT 'queued',
  "lead_id" text,
  "form_id" text,
  "field_names" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "seen_count" integer NOT NULL DEFAULT 1,
  "attempts" integer NOT NULL DEFAULT 0,
  "error" text,
  "received_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "meta_lead_events_lead" ON "meta_lead_events" ("meta_lead_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meta_lead_events_status" ON "meta_lead_events" ("status", "received_at");
