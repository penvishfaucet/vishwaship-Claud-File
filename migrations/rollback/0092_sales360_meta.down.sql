-- Rollback of 0092_sales360_meta.sql. Run by hand, after a backup. Never run automatically.
-- Loses: the Meta ingestion log and the campaign / ad set / ad / form IDs on leads (campaign and ad names stay).
DROP TABLE IF EXISTS "meta_lead_events";
DROP INDEX IF EXISTS "crm_leads_meta_campaign";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "meta_campaign_id", DROP COLUMN IF EXISTS "meta_adset_id", DROP COLUMN IF EXISTS "meta_adset_name",
  DROP COLUMN IF EXISTS "meta_ad_id", DROP COLUMN IF EXISTS "meta_form_id", DROP COLUMN IF EXISTS "meta_form_name", DROP COLUMN IF EXISTS "meta_platform",
  DROP COLUMN IF EXISTS "meta_is_organic", DROP COLUMN IF EXISTS "meta_created_at", DROP COLUMN IF EXISTS "sla_escalated_at";
