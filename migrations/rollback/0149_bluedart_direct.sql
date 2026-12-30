UPDATE "price_lists" SET "margins" = "margins" - 'bluedart:B2C' - 'bluedart:B2B';
UPDATE "markup_rules" SET "cleared_at" = now() WHERE "provider" IN ('bluedart', 'bluedart:B2C', 'bluedart:B2B') AND "cleared_at" IS NULL;
UPDATE "provider_accounts" SET "status" = 'archived' WHERE "id" IN ('pa_bluedart_b2c', 'pa_bluedart_b2b');
