-- Any other charge a courier partner takes for a shipment (owner 2026-12-23): one row per courier line, debited once with margin.
-- state: pending | charged | held (a person decides) | dismissed | refunded. Rollback: migrations/rollback/0133_courier_extra_charges.down.sql
CREATE TABLE IF NOT EXISTS "courier_extra_charges" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL,
  "shipment_id" text NOT NULL,
  "line_id" text NOT NULL,
  "kind" text DEFAULT 'other' NOT NULL,
  "label" text NOT NULL,
  "courier_at" timestamp with time zone NOT NULL,
  "courier_pre_paise" bigint NOT NULL,
  "courier_gst_paise" bigint NOT NULL,
  "charge_paise" bigint DEFAULT 0 NOT NULL,
  "state" text NOT NULL,
  "hold_reason" text,
  "charged_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "courier_extra_line" ON "courier_extra_charges" ("line_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_extra_shipment" ON "courier_extra_charges" ("shipment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_extra_org" ON "courier_extra_charges" ("org_id", "charged_at");
