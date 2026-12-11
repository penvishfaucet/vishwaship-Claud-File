ALTER TABLE "billing_documents" DROP COLUMN IF EXISTS "recipient_state";
ALTER TABLE "billing_documents" DROP COLUMN IF EXISTS "recipient_address";
ALTER TABLE "orgs" DROP COLUMN IF EXISTS "gst_legal_name";
