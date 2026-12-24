-- Back to the 10% default of migration 0063 (the exact earlier values are in the Audit Log, pricing.default_replaced).
UPDATE "markup_rules" SET "bps" = 1000 WHERE "provider" = 'delhivery_b2c' AND "cleared_at" IS NULL AND ("created_by" = 'system:owner-2026-12-24' OR "id" LIKE 'mk_dlvb2c_%');
UPDATE "price_lists" SET "margins" = "margins" || '{"delhivery_b2c": 1000}'::jsonb;
