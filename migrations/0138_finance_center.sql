-- Finance & Accounts (owner 2026-12-25). Only adds: bill details on expenses, recurring expenses, checked findings, wallet terms.
-- Rollback: migrations/rollback/0138_finance_center.down.sql
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "title" text;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "vendor" text;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "billing_period" text;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "payment_method" text;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "payment_status" text DEFAULT 'paid' NOT NULL;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "invoice_number" text;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "file_key" text;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "schedule_id" text;--> statement-breakpoint
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "dedupe_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "business_expenses_dedupe" ON "business_expenses" ("dedupe_key");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "expense_schedules" (
  "id" text PRIMARY KEY NOT NULL,
  "title" text NOT NULL,
  "category" text NOT NULL,
  "vendor" text,
  "note" text,
  "amount_paise" bigint NOT NULL,
  "gst_paise" bigint DEFAULT 0 NOT NULL,
  "gst_credit" boolean DEFAULT false NOT NULL,
  "frequency" text NOT NULL,
  "spread" boolean DEFAULT false NOT NULL,
  "payment_method" text,
  "starts_on" text NOT NULL,
  "ends_on" text,
  "active" boolean DEFAULT true NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fin_findings" (
  "key" text PRIMARY KEY NOT NULL,
  "status" text NOT NULL,
  "note" text NOT NULL,
  "amount_paise" bigint DEFAULT 0 NOT NULL,
  "decided_by" text,
  "decided_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "partner_wallets" ADD COLUMN IF NOT EXISTS "hold_paise" bigint;--> statement-breakpoint
ALTER TABLE "partner_wallets" ADD COLUMN IF NOT EXISTS "deposit_paise" bigint;--> statement-breakpoint
ALTER TABLE "partner_wallets" ADD COLUMN IF NOT EXISTS "credit_limit_paise" bigint;--> statement-breakpoint
ALTER TABLE "partner_wallets" ADD COLUMN IF NOT EXISTS "terms_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipments_created" ON "shipments" ("created_at");
