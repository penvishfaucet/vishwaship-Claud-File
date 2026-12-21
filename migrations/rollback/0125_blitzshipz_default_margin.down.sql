DELETE FROM "markup_rules" WHERE "provider" IN ('blitzshipz', 'blitzshipz:B2C');
UPDATE "price_lists" SET "margins" = "margins" - 'blitzshipz';
