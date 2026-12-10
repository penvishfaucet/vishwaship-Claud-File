-- Sales360: six sales steps + Closed, and automatic business / channel classification (owner 2026-12-11).
-- The old 14-stage value, close reason and quality are kept in *_v1 columns (nothing lost; see the rollback).
-- Rollback: migrations/rollback/0097_sales360_six_steps.down.sql
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "stage_v1" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "lost_reason_v1" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "quality_v1" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "business_type" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "sell_channel" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "classified_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "converted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "first_recharge_paise" bigint;
--> statement-breakpoint
UPDATE "crm_leads" SET "stage_v1" = "stage", "lost_reason_v1" = "lost_reason", "quality_v1" = "quality" WHERE "stage_v1" IS NULL;
--> statement-breakpoint
UPDATE "crm_leads" SET
  "lost_reason" = CASE WHEN "stage" = 'lost' THEN (CASE
      WHEN "quality" = 'junk' THEN 'junk'
      WHEN "lost_reason" = 'invalid' THEN 'invalid'
      WHEN "lost_reason" = 'duplicate' THEN 'duplicate'
      WHEN "lost_reason" IN ('not_interested', 'price', 'competitor', 'no_need', 'not_a_fit', 'serviceability') THEN 'not_interested'
      ELSE 'other' END) ELSE NULL END,
  "converted_at" = CASE WHEN "stage" = 'converted' THEN "stage_changed_at" ELSE NULL END,
  "stage" = CASE "stage"
      WHEN 'assigned' THEN 'new' WHEN 'attempted' THEN 'new' WHEN 'contacted' THEN 'new'
      WHEN 'qualified' THEN 'potential' WHEN 'requirement' THEN 'potential'
      WHEN 'quotation' THEN 'follow_up' WHEN 'negotiation' THEN 'follow_up'
      WHEN 'signup_sent' THEN 'interested' WHEN 'registered' THEN 'interested' WHEN 'kyc_pending' THEN 'interested'
      WHEN 'activated' THEN 'recharge_pending' WHEN 'lost' THEN 'closed' ELSE "stage" END,
  "quality" = CASE "quality" WHEN 'potential' THEN 'warm' WHEN 'junk' THEN 'unrated' ELSE "quality" END
WHERE "stage_v1" = "stage";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_stage_class_idx" ON "crm_leads" ("stage", "business_type", "sell_channel", "segment");
