-- Undo 0121: Same Day Delivery via Porter. Take a copy of same_day_orders first: it holds what was charged.
DELETE FROM "feature_overrides" WHERE "module" = 'same_day_porter';
DROP TABLE IF EXISTS "same_day_events";
DROP TABLE IF EXISTS "same_day_orders";
DROP TABLE IF EXISTS "same_day_settings";
