DROP INDEX IF EXISTS "crm_leads_cadence_idx";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "cadence_next_at";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "cadence_next";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "wa_steps";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "cadence_start_at";
