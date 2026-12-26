-- Franchise Lite (owner 2026-12-26): a chosen account adds its own margin to our rates. The margin at booking time stays
-- with the shipment; the wallet is never charged for it. Receipts are the account's own bills to its customers.
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "lite_margin_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "franchise_lite_settings" (
  "org_id" text PRIMARY KEY NOT NULL REFERENCES "orgs"("id"),
  "margin_bps" integer DEFAULT 0 NOT NULL,
  "margin_flat_paise" bigint DEFAULT 0 NOT NULL,
  "seller" jsonb,
  "updated_by" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "franchise_lite_receipts" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "shipment_id" text NOT NULL REFERENCES "shipments"("id"),
  "fy" text NOT NULL,
  "seq" integer NOT NULL,
  "number" text NOT NULL,
  "data" jsonb NOT NULL,
  "total_paise" bigint NOT NULL,
  "updated_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_lite_receipts_shipment" ON "franchise_lite_receipts" USING btree ("shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_lite_receipts_seq" ON "franchise_lite_receipts" USING btree ("org_id","fy","seq");
