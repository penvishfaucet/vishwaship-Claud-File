-- Linked listings (2026-12-21): separate products of one store shown as each other's colours / designs, like on Amazon or Flipkart.
-- Listings with the same link_group are linked; link_info = {"option": "Colour", "value": "Black", "sort": 0}. Existing products are not changed.
ALTER TABLE "store_products" ADD COLUMN IF NOT EXISTS "link_group" text;--> statement-breakpoint
ALTER TABLE "store_products" ADD COLUMN IF NOT EXISTS "link_info" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_products_link_idx" ON "store_products" ("store_id", "link_group");
