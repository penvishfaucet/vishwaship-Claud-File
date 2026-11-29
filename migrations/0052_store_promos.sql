-- WhatsApp offers for Online Store buyers (owner 2026-11-29): a buyer who said yes (checkout box, login box or My Account)
-- and came back without ordering gets at most one offer a week. last_seen_at = their last visit while logged in or cart
-- save; last_promo_at / promos_sent = the weekly limit.
ALTER TABLE "store_carts" ADD COLUMN IF NOT EXISTS "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "store_carts" ADD COLUMN IF NOT EXISTS "last_promo_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "store_carts" ADD COLUMN IF NOT EXISTS "promos_sent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_carts_seen" ON "store_carts" USING btree ("wa_opt_in","last_seen_at");
