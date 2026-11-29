-- Franchise P&L (owner 2026-11-29): the franchise's own business expenses (rent, staff, ads…) for its net profit.
-- Shipment margins come from the booking price snapshot (quotes.priced); nothing else changes.
CREATE TABLE IF NOT EXISTS "franchise_expenses" (
	"id" text PRIMARY KEY NOT NULL,
	"franchise_id" text NOT NULL REFERENCES "franchises"("id"),
	"category" text NOT NULL,
	"spent_on" timestamp with time zone NOT NULL,
	"amount_paise" bigint NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_by" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "franchise_expenses_fr_date" ON "franchise_expenses" USING btree ("franchise_id","spent_on");
