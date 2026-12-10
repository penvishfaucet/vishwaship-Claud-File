-- Rollback of 0093_sales360_automation.sql. Run by hand, after a backup. Never run automatically.
-- Loses: the automation send log and the STOP opt-out marks on leads (opted-out numbers could be messaged again).
DROP TABLE IF EXISTS "crm_automation_runs";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "wa_opt_out_at";
