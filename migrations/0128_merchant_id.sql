-- Merchant ID (owner 2026-12-22): a 6-digit number for every customer account, given by the database when the account is created.
-- Unique by construction: the counter goes 1, 2, 3 … and 387973 shares no factor with 900000, so the first 900,000 accounts all get
-- different numbers from 100000 to 999999, not in order (the number does not tell how many customers there are).
-- Existing accounts get theirs in this step. Rollback: rollback/0128_merchant_id.down.sql
CREATE SEQUENCE IF NOT EXISTS "merchant_no" START 1;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "merchant_id" text DEFAULT (100000 + (nextval('merchant_no') * 387973) % 900000)::text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "orgs_merchant_id" ON "orgs" ("merchant_id");
