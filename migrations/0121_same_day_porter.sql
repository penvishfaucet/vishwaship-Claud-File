-- Same Day Delivery within the city via Porter: a separate system with its own tables (owner 2026-12-17).
-- ON for one account: Penvish Bath Fitting. The name must match exactly one account.
-- Rollback: rollback/0121_same_day_porter.down.sql
CREATE TABLE IF NOT EXISTS "same_day_settings" (
  "id" text PRIMARY KEY,
  "enabled" boolean NOT NULL DEFAULT false,
  "mode" text NOT NULL DEFAULT 'live',
  "live_key_enc" text,
  "live_key_hint" text,
  "test_key_enc" text,
  "test_key_hint" text,
  "webhook_token_enc" text,
  "margin_bps" integer NOT NULL DEFAULT 1000,
  "min_margin_paise" bigint NOT NULL DEFAULT 1000,
  "rcm_bps" integer NOT NULL DEFAULT 500,
  "vehicles" jsonb NOT NULL DEFAULT '["two_wheeler"]'::jsonb,
  "last_test_ok" boolean,
  "last_test_at" timestamptz,
  "last_test_message" text,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
INSERT INTO "same_day_settings" ("id") VALUES ('porter') ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "same_day_orders" (
  "id" text PRIMARY KEY,
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "number" text NOT NULL,
  "client_key" text NOT NULL,
  "request_id" text NOT NULL,
  "mode" text NOT NULL,
  "status" text NOT NULL DEFAULT 'creating',
  "city" text NOT NULL,
  "warehouse_id" text,
  "vehicle_type" text NOT NULL,
  "vehicle_label" text NOT NULL,
  "pickup" jsonb NOT NULL,
  "drop" jsonb NOT NULL,
  "goods" text NOT NULL,
  "note" text,
  "pricing" jsonb NOT NULL,
  "quoted_fare_paise" bigint NOT NULL,
  "actual_fare_paise" bigint,
  "fare_final" boolean NOT NULL DEFAULT false,
  "cost_paise" bigint NOT NULL,
  "sell_paise" bigint NOT NULL,
  "charged_paise" bigint NOT NULL DEFAULT 0,
  "reservation_id" text,
  "porter_order_id" text,
  "tracking_url" text,
  "driver" jsonb,
  "estimated_pickup_at" timestamptz,
  "accepted_at" timestamptz,
  "started_at" timestamptz,
  "ended_at" timestamptz,
  "cancelled_at" timestamptz,
  "error" text,
  "attention" text,
  "next_poll_at" timestamptz,
  "polls" integer NOT NULL DEFAULT 0,
  "created_by" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "same_day_orders_client_key" ON "same_day_orders" ("org_id", "client_key");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "same_day_orders_number" ON "same_day_orders" ("number");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "same_day_orders_porter" ON "same_day_orders" ("porter_order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "same_day_orders_org" ON "same_day_orders" ("org_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "same_day_orders_poll" ON "same_day_orders" ("next_poll_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "same_day_events" (
  "id" text PRIMARY KEY,
  "order_id" text NOT NULL,
  "kind" text NOT NULL,
  "details" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "same_day_events_order" ON "same_day_events" ("order_id", "created_at");
--> statement-breakpoint
INSERT INTO "feature_overrides" ("id", "org_id", "module", "enabled", "updated_by")
SELECT 'fo_sdp_' || substr(md5(random()::text), 1, 20), min("id"), 'same_day_porter', true, 'system'
FROM "orgs" WHERE "business_name" ~* '^\s*penvish\s+bath\s+fittings?\s*$'
HAVING count(*) = 1
ON CONFLICT ("org_id", "module") DO UPDATE SET "enabled" = true, "updated_at" = now();
--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_sdp' || substr(md5(random()::text), 1, 18), 'system', 'features.override', 'module', 'same_day_porter',
  jsonb_build_object('matches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o."id", 'name', o."business_name")) FROM "orgs" o
    WHERE o."business_name" ~* 'penvish\s+bath'), '[]'::jsonb),
    'reason', 'owner 2026-12-17: Same Day Delivery via Porter, first on Penvish Bath Fitting only');
