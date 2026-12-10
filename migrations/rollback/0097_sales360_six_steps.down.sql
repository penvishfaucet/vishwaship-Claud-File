-- Rollback of 0097_sales360_six_steps.sql. Run by hand, after a backup. Never run automatically.
-- Leads that existed before 0097 get their exact old stage / reason / quality back; newer leads are mapped to the
-- nearest old stage. Loses: business / channel classification and the recorded conversion date / first recharge.
UPDATE "crm_leads" SET "stage" = "stage_v1", "lost_reason" = "lost_reason_v1", "quality" = "quality_v1" WHERE "stage_v1" IS NOT NULL;
UPDATE "crm_leads" SET "stage" = CASE "stage" WHEN 'potential' THEN 'qualified' WHEN 'follow_up' THEN 'quotation' WHEN 'interested' THEN 'signup_sent'
  WHEN 'recharge_pending' THEN 'activated' WHEN 'closed' THEN 'lost' ELSE "stage" END WHERE "stage_v1" IS NULL;
DROP INDEX IF EXISTS "crm_leads_stage_class_idx";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "stage_v1", DROP COLUMN IF EXISTS "lost_reason_v1", DROP COLUMN IF EXISTS "quality_v1",
  DROP COLUMN IF EXISTS "business_type", DROP COLUMN IF EXISTS "sell_channel", DROP COLUMN IF EXISTS "classified_at",
  DROP COLUMN IF EXISTS "converted_at", DROP COLUMN IF EXISTS "first_recharge_paise";
