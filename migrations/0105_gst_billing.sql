-- GST billing (owner 2026-12-12): the customer's GST legal name, and the bill-to address + state snapshotted on every
-- Vishwaship tax invoice / credit note / debit note (printed on the invoice; never changes after posting).
-- Rollback: migrations/rollback/0105_gst_billing.down.sql
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "gst_legal_name" text;
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "recipient_address" text;
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "recipient_state" text;
--> statement-breakpoint
-- Owner 2026-12-12: Vishwaship's GST registration on every invoice. Only a saved row with no GSTIN is filled (with no
-- saved row the code defaults in src/lib/company.ts already carry it); other saved company details are kept.
UPDATE "pricing_settings" SET
  "value" = "value" || jsonb_build_object('legalName', 'Monty Panchal', 'tradeName', 'Vishwaship Technology Solutions', 'gstin', '05CZSPP7978K3Z3', 'pan', 'CZSPP7978K', 'stateCode', '05',
    'address', 'Ground Floor, House No. 15, Panchal Villa, Pink City, Near DPM Hyundai, Bahadarabad, Haridwar, Uttarakhand - 249402'),
  "version" = "version" + 1, "updated_at" = now()
WHERE "key" = 'company_billing' AND coalesce("value"->>'gstin', '') IN ('', '05CZSPP7978K3Z3');
