-- Rollback of 0094_sales360_calendar_quotes.sql. Run by hand, after a backup. Never run automatically.
-- Loses: the calendar events and the rate-link details of Sales360 quotations (the quotes, their numbers and text stay).
DROP TABLE IF EXISTS "crm_events";
DROP INDEX IF EXISTS "sales_quotes_status_idx";
ALTER TABLE "sales_quotes" DROP COLUMN IF EXISTS "link_id", DROP COLUMN IF EXISTS "plan", DROP COLUMN IF EXISTS "origin", DROP COLUMN IF EXISTS "adj_bps",
  DROP COLUMN IF EXISTS "cover_bps", DROP COLUMN IF EXISTS "approved_by", DROP COLUMN IF EXISTS "approved_at", DROP COLUMN IF EXISTS "decision_note";
