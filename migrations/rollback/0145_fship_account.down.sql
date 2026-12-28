UPDATE "price_lists" SET "margins" = "margins" - 'fship';
UPDATE "markup_rules" SET "cleared_at" = now() WHERE "provider" IN ('fship', 'fship:B2C') AND "cleared_at" IS NULL;
UPDATE "provider_accounts" SET "status" = 'archived' WHERE "adapter" = 'fship';
