DROP INDEX IF EXISTS "store_products_link_idx";
ALTER TABLE "store_products" DROP COLUMN IF EXISTS "link_info";
ALTER TABLE "store_products" DROP COLUMN IF EXISTS "link_group";
