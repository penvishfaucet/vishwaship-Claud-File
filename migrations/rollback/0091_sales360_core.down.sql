-- Rollback of 0091_sales360_core.sql. Run by hand, after a backup. Never run automatically.
-- Loses: Sales360 stage / quality / score / lead numbers and the assignment history. (lost_reason belongs to migration 0087 and stays.) Leads, notes and the old
-- status stay, so the old CRM keeps working.
DROP TABLE IF EXISTS "crm_lead_assignments";
ALTER TABLE "sales_reps" DROP COLUMN IF EXISTS "is_manager";
DROP INDEX IF EXISTS "crm_leads_stage";
DROP INDEX IF EXISTS "crm_leads_email_norm";
DROP INDEX IF EXISTS "crm_leads_lead_no";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "lead_no", DROP COLUMN IF EXISTS "stage", DROP COLUMN IF EXISTS "quality",
  DROP COLUMN IF EXISTS "score", DROP COLUMN IF EXISTS "score_reasons", DROP COLUMN IF EXISTS "email_norm",
  DROP COLUMN IF EXISTS "daily_orders", DROP COLUMN IF EXISTS "sales_channel", DROP COLUMN IF EXISTS "stage_changed_at",
  DROP COLUMN IF EXISTS "first_contact_at", DROP COLUMN IF EXISTS "sla_due_at", DROP COLUMN IF EXISTS "assigned_at";
DROP SEQUENCE IF EXISTS "crm_leads_lead_no_seq";
