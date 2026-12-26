DROP TABLE IF EXISTS "franchise_lite_receipts";
DROP TABLE IF EXISTS "franchise_lite_settings";
ALTER TABLE "shipments" DROP COLUMN IF EXISTS "lite_margin_paise";
