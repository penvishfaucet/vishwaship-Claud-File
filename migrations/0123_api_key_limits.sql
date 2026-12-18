-- Public API safety limits (owner 2026-12-18): every API key gets its own limits so a client store can only do what it needs.
--   allowed_ips        : optional list of IPs the key may be used from (empty = any)
--   daily_order_limit  : most orders the key may create in one day (IST); default 500
--   max_order_value_paise : largest declared value per order allowed through the key; default Rs 1,00,000
--   auto_book          : "off" (orders wait in New), "rules" (your Auto-Assign rules) or "cheapest" — book as soon as the order arrives
-- Rollback: migrations/rollback/0123_api_key_limits.down.sql
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "allowed_ips" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "daily_order_limit" integer NOT NULL DEFAULT 500;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "max_order_value_paise" bigint NOT NULL DEFAULT 10000000;
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "auto_book" text NOT NULL DEFAULT 'off';
