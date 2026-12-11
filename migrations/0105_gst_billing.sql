-- GST billing (owner 2026-12-12): the customer's GST legal name, and the bill-to address + state snapshotted on every
-- Vishwaship tax invoice / credit note / debit note (printed on the invoice; never changes after posting).
-- Rollback: migrations/rollback/0105_gst_billing.down.sql
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "gst_legal_name" text;
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "recipient_address" text;
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "recipient_state" text;
