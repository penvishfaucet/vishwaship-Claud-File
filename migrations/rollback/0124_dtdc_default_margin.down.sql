DELETE FROM "markup_rules" WHERE "provider" IN ('dtdc', 'dtdc:B2C');
UPDATE "price_lists" SET "margins" = "margins" - 'dtdc';
