-- Rollback of 0129_gst_finance. The enum value staff_role 'ca' stays (PostgreSQL cannot drop it); move CA users to 'readonly' first.
-- Export the tables below first if they hold data the CA needs.
DROP TRIGGER IF EXISTS "billing_documents_no_change" ON "billing_documents";
DROP FUNCTION IF EXISTS billing_documents_immutable();
DROP TABLE IF EXISTS "export_jobs","store_fee_rules","gst_vouchers","bank_lines","gstr2b_lines","fin_imports","ca_approvals","gst_filings","fin_periods","acc_lines","acc_journals","invoice_drafts","org_gst_registrations","gst_service_configs","doc_sequences";
DROP FUNCTION IF EXISTS acc_append_only();
DROP INDEX IF EXISTS "billing_documents_date";
ALTER TABLE "billing_documents" DROP COLUMN IF EXISTS "source", DROP COLUMN IF EXISTS "file_key", DROP COLUMN IF EXISTS "file_sha256", DROP COLUMN IF EXISTS "published_at", DROP COLUMN IF EXISTS "issuer", DROP COLUMN IF EXISTS "settlement", DROP COLUMN IF EXISTS "irn", DROP COLUMN IF EXISTS "irn_ack_no", DROP COLUMN IF EXISTS "irn_ack_at", DROP COLUMN IF EXISTS "irn_qr";
ALTER TABLE "store_orders" DROP COLUMN IF EXISTS "fee_bps", DROP COLUMN IF EXISTS "fee_base_paise", DROP COLUMN IF EXISTS "fee_rule";
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1800580000000;
