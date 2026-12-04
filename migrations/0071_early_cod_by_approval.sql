-- Early COD (owner 2026-12-05): off for every account, the owner's own included. Vishwaship turns it on per account in
-- Admin; plans and the global switch no longer give it. Active subscriptions end now (later payouts: standard cycle).
UPDATE "early_cod_subscriptions" SET "status" = 'cancelled', "cancelled_at" = now() WHERE "status" = 'active';--> statement-breakpoint
DELETE FROM "feature_overrides" WHERE "module" = 'early_cod';
