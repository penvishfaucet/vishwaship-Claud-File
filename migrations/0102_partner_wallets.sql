-- Courier partner wallets (owner 2026-12-11): what each partner (Velocity, Shipmozo B2B / B2C, Delhivery B2B, Shypfy …)
-- should hold according to Vishwaship's own records vs what the partner shows, line by line.
-- Rollback: migrations/rollback/0102_partner_wallets.down.sql
CREATE TABLE IF NOT EXISTS "partner_wallets" (
  "id" text PRIMARY KEY NOT NULL,
  "label" text NOT NULL,
  "provider_account_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "opening_paise" bigint DEFAULT 0 NOT NULL,
  "opening_at" timestamp with time zone NOT NULL,
  "low_balance_paise" bigint DEFAULT 200000 NOT NULL,
  "tolerance_paise" bigint DEFAULT 1000 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "last_sync_at" timestamp with time zone,
  "last_sync_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "partner_wallet_moves" (
  "id" text PRIMARY KEY NOT NULL,
  "wallet_id" text NOT NULL REFERENCES "partner_wallets"("id"),
  "kind" text NOT NULL,
  "amount_paise" bigint NOT NULL,
  "at" timestamp with time zone NOT NULL,
  "reference" text,
  "note" text,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_wallet_moves_wallet" ON "partner_wallet_moves" ("wallet_id", "at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "partner_wallet_readings" (
  "id" text PRIMARY KEY NOT NULL,
  "wallet_id" text NOT NULL REFERENCES "partner_wallets"("id"),
  "at" timestamp with time zone NOT NULL,
  "actual_paise" bigint NOT NULL,
  "expected_paise" bigint NOT NULL,
  "open_paise" bigint DEFAULT 0 NOT NULL,
  "diff_paise" bigint NOT NULL,
  "status" text NOT NULL,
  "source" text NOT NULL,
  "note" text,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_wallet_readings_wallet" ON "partner_wallet_readings" ("wallet_id", "at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "partner_statement_lines" (
  "id" text PRIMARY KEY NOT NULL,
  "wallet_id" text NOT NULL REFERENCES "partner_wallets"("id"),
  "ext_id" text NOT NULL,
  "at" timestamp with time zone NOT NULL,
  "amount_paise" bigint NOT NULL,
  "description" text,
  "awb" text,
  "reference" text,
  "balance_after_paise" bigint,
  "source" text NOT NULL,
  "shipment_id" text,
  "expected_paise" bigint,
  "verdict" text DEFAULT 'unchecked' NOT NULL,
  "diff_paise" bigint DEFAULT 0 NOT NULL,
  "note" text,
  "resolution" text,
  "resolved_by" text,
  "resolved_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_statement_lines_ext" ON "partner_statement_lines" ("wallet_id", "ext_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_statement_lines_awb" ON "partner_statement_lines" ("awb");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_statement_lines_wallet_at" ON "partner_statement_lines" ("wallet_id", "at");
