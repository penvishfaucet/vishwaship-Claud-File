DROP INDEX IF EXISTS "shipments_created";
ALTER TABLE "partner_wallets" DROP COLUMN IF EXISTS "terms_at", DROP COLUMN IF EXISTS "credit_limit_paise", DROP COLUMN IF EXISTS "deposit_paise", DROP COLUMN IF EXISTS "hold_paise";
DROP TABLE IF EXISTS "fin_findings";
DROP TABLE IF EXISTS "expense_schedules";
DROP INDEX IF EXISTS "business_expenses_dedupe";
ALTER TABLE "business_expenses" DROP COLUMN IF EXISTS "dedupe_key", DROP COLUMN IF EXISTS "schedule_id", DROP COLUMN IF EXISTS "file_key", DROP COLUMN IF EXISTS "invoice_number", DROP COLUMN IF EXISTS "payment_status", DROP COLUMN IF EXISTS "payment_method", DROP COLUMN IF EXISTS "billing_period", DROP COLUMN IF EXISTS "vendor", DROP COLUMN IF EXISTS "title";
