-- Rollback of 0099_price_lists.sql. Run by hand, after a backup. Never run automatically.
-- Loses: the named price lists. Account margins and provider defaults (markup_rules) are untouched, so prices stay the same.
DROP TABLE IF EXISTS "price_lists";
DELETE FROM "org_settings" WHERE "key" = 'price_list';
