-- Flat rate plans (owner 2026-12-13): a price list is either zone-wise (the default kind, every list so far) or Flat
-- (the all-India Flat rate built from the same margins, as on the link PDF and calculator). Flat lists are never the
-- default. Additive only. Rollback: migrations/rollback/0106_price_list_kind.down.sql
ALTER TABLE "price_lists" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'zone' NOT NULL;
