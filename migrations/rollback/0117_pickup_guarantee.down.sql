DELETE FROM "feature_overrides" WHERE "module" IN ('pickup_guarantee', 'call_me');
DROP TABLE IF EXISTS "callback_requests";
DROP TABLE IF EXISTS "pickup_guarantees";
