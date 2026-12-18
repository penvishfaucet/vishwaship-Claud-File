ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "allowed_ips";
ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "daily_order_limit";
ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "max_order_value_paise";
ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "auto_book";
