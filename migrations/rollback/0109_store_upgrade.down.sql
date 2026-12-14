-- Rollback of 0109_store_upgrade. Drops only what 0109 added. Run it only after the app code is rolled back too.
-- Take a database backup first: variant photo lists, swatch colours and catalogue sync history are lost.
DROP TABLE IF EXISTS "store_funnel_daily";
DROP TABLE IF EXISTS "store_meta_events";
DROP TABLE IF EXISTS "store_catalog_runs";
DROP TABLE IF EXISTS "store_catalog_items";
ALTER TABLE "store_products" DROP COLUMN IF EXISTS "brand";
ALTER TABLE "store_products" DROP COLUMN IF EXISTS "image_alts";
ALTER TABLE "store_products" DROP COLUMN IF EXISTS "option_styles";
ALTER TABLE "store_product_variants" DROP COLUMN IF EXISTS "updated_at";
ALTER TABLE "store_product_variants" DROP COLUMN IF EXISTS "low_stock_at";
ALTER TABLE "store_product_variants" DROP COLUMN IF EXISTS "height_mm";
ALTER TABLE "store_product_variants" DROP COLUMN IF EXISTS "breadth_mm";
ALTER TABLE "store_product_variants" DROP COLUMN IF EXISTS "length_mm";
ALTER TABLE "store_product_variants" DROP COLUMN IF EXISTS "images";
ALTER TABLE "store_product_variants" DROP COLUMN IF EXISTS "barcode";
