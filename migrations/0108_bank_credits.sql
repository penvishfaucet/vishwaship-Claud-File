-- Semi-automatic UPI (owner 2026-12-14): bank credit SMS forwarded from the owner's phone are stored here and matched
-- to Manual UPI recharge requests by UTR + exact amount. The app also creates this table on first use (CREATE IF NOT
-- EXISTS in src/server/payments/bank-credits.ts), so it works even if this migration is ordered before a newer one.
-- Rollback: migrations/rollback/0108_bank_credits.down.sql
CREATE TABLE IF NOT EXISTS "bank_credits" (
  "id" text PRIMARY KEY NOT NULL,
  "utr" text,
  "amount_paise" bigint,
  "sender" text,
  "raw_text" text NOT NULL,
  "source" text DEFAULT 'sms' NOT NULL,
  "status" text DEFAULT 'unmatched' NOT NULL,
  "recharge_id" text,
  "note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bank_credits_utr" ON "bank_credits" USING btree ("utr") WHERE "bank_credits"."utr" is not null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bank_credits_created" ON "bank_credits" USING btree ("created_at");
