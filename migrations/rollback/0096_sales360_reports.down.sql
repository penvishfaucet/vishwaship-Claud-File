-- Rollback of 0096_sales360_reports.sql. Run by hand, after a backup. Never run automatically.
-- Loses: per-campaign spend (re-read from Meta on the next sync) and the Conversions API send log.
DROP TABLE IF EXISTS "meta_campaign_spend";
DROP TABLE IF EXISTS "meta_capi_events";
