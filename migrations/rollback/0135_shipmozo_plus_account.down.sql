-- Accounts that already booked are archived, never deleted.
UPDATE "price_lists" SET "margins" = "margins" - 'shipmozo_plus:B2C' - 'shipmozo_plus:B2B';
UPDATE "markup_rules" SET "cleared_at" = now() WHERE "provider" LIKE 'shipmozo_plus%' AND "cleared_at" IS NULL;
UPDATE "provider_accounts" SET "status" = 'archived' WHERE "adapter" = 'shipmozo_plus';
