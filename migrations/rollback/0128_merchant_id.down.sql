DROP INDEX IF EXISTS "orgs_merchant_id";
ALTER TABLE "orgs" DROP COLUMN IF EXISTS "merchant_id";
DROP SEQUENCE IF EXISTS "merchant_no";
