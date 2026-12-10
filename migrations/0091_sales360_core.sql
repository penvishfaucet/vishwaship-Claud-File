-- Sales360 phase 1: pipeline stage, quality, score, attribution-ready fields and assignment history on the existing
-- CRM leads (reuses the team portal columns lost_reason / monthly_shipments / segment / cod_need from 0087). Additive only; old "status" stays and is kept in sync by the app.
-- Rollback: migrations/rollback/0091_sales360_core.down.sql
CREATE SEQUENCE IF NOT EXISTS "crm_leads_lead_no_seq" START 1001;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "lead_no" integer;
--> statement-breakpoint
UPDATE "crm_leads" l SET "lead_no" = r.n FROM (SELECT "id", 1000 + row_number() OVER (ORDER BY "created_at", "id") AS n FROM "crm_leads") r WHERE r."id" = l."id" AND l."lead_no" IS NULL;
--> statement-breakpoint
SELECT setval('crm_leads_lead_no_seq', GREATEST(1001, (SELECT coalesce(max("lead_no"), 1000) + 1 FROM "crm_leads")), false);
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "lead_no" SET DEFAULT nextval('crm_leads_lead_no_seq');
--> statement-breakpoint
ALTER TABLE "crm_leads" ALTER COLUMN "lead_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "stage" text NOT NULL DEFAULT 'new';
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "quality" text NOT NULL DEFAULT 'unrated';
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "score" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "score_reasons" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "email_norm" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "daily_orders" integer;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "sales_channel" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "stage_changed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "first_contact_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "sla_due_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "assigned_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "crm_leads" SET
  "stage" = CASE "status"
    WHEN 'new' THEN CASE WHEN "assigned_to" IS NULL THEN 'new' ELSE 'assigned' END
    WHEN 'contacted' THEN CASE WHEN "connected_at" IS NOT NULL OR "last_wa_in_at" IS NOT NULL THEN 'contacted' ELSE 'attempted' END
    WHEN 'follow_up' THEN CASE WHEN "connected_at" IS NOT NULL OR "last_wa_in_at" IS NOT NULL THEN 'contacted' ELSE 'attempted' END
    WHEN 'interested' THEN 'qualified'
    WHEN 'signed_up' THEN 'registered'
    ELSE 'lost' END,
  "lost_reason" = CASE WHEN "status" NOT IN ('not_interested', 'lost') THEN "lost_reason" WHEN "lost_reason" IS NOT NULL THEN "lost_reason" WHEN "status" = 'not_interested' THEN 'not_interested' WHEN "last_call_outcome" = 'wrong_number' THEN 'invalid' ELSE 'other' END,
  "quality" = CASE WHEN "temperature" = 'hot' THEN 'hot' WHEN "temperature" = 'cold' THEN 'cold' WHEN "temperature" = 'potential' THEN 'potential'
    WHEN "priority" >= 3 THEN 'hot' WHEN "priority" = 2 THEN 'warm' WHEN "priority" <= 0 THEN 'cold' ELSE 'unrated' END,
  "email_norm" = nullif(lower(trim("email")), ''),
  "first_contact_at" = coalesce("connected_at", "first_messaged_at", "last_call_at"),
  "assigned_at" = CASE WHEN "assigned_to" IS NOT NULL THEN "created_at" END,
  "stage_changed_at" = "updated_at";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_stage" ON "crm_leads" ("stage", "updated_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_email_norm" ON "crm_leads" ("email_norm");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_leads_lead_no" ON "crm_leads" ("lead_no");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_lead_assignments" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text NOT NULL REFERENCES "crm_leads"("id"),
  "from_user_id" text,
  "to_user_id" text,
  "by_user_id" text,
  "mode" text NOT NULL DEFAULT 'manual',
  "reason" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_lead_assignments_lead" ON "crm_lead_assignments" ("lead_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_lead_assignments_to" ON "crm_lead_assignments" ("to_user_id", "created_at");
--> statement-breakpoint
ALTER TABLE "sales_reps" ADD COLUMN IF NOT EXISTS "is_manager" boolean NOT NULL DEFAULT false;
