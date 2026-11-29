-- Franchise ownership at booking time (owner 2026-11-29): every shipment remembers the franchise its customer belonged
-- to when it was booked, so after a customer moves (Admin-approved transfer) old shipments, commission, invoices and
-- disputes stay with the old franchise and only new bookings go to the new one. A trigger sets it on every insert
-- (all booking paths). franchise_org_links keeps the ownership history; franchise_transfers the requests and approvals.
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "franchise_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipments_franchise" ON "shipments" USING btree ("franchise_id","created_at");--> statement-breakpoint
UPDATE "shipments" s SET "franchise_id" = o."franchise_id" FROM "orgs" o
  WHERE o."id" = s."org_id" AND o."franchise_id" IS NOT NULL AND s."franchise_id" IS NULL
  AND s."created_at" >= coalesce(o."franchise_linked_at", o."created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION shipments_set_franchise() RETURNS trigger AS $$
BEGIN
  IF NEW.franchise_id IS NULL THEN
    SELECT franchise_id INTO NEW.franchise_id FROM orgs WHERE id = NEW.org_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS shipments_franchise_on_insert ON "shipments";--> statement-breakpoint
CREATE TRIGGER shipments_franchise_on_insert BEFORE INSERT ON "shipments" FOR EACH ROW EXECUTE FUNCTION shipments_set_franchise();--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "franchise_org_links" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"franchise_id" text NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"to_at" timestamp with time zone,
	"source" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "franchise_org_links_org" ON "franchise_org_links" USING btree ("org_id");--> statement-breakpoint
INSERT INTO "franchise_org_links" ("id", "org_id", "franchise_id", "from_at", "source")
  SELECT 'fol_' || o."id", o."id", o."franchise_id", coalesce(o."franchise_linked_at", o."created_at"), coalesce(o."franchise_link_source", 'admin')
  FROM "orgs" o WHERE o."franchise_id" IS NOT NULL ON CONFLICT DO NOTHING;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "franchise_transfers" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"from_franchise_id" text,
	"to_franchise_id" text,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" text,
	"requested_kind" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_transfers_pending" ON "franchise_transfers" USING btree ("org_id") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "franchise_alerts" (
	"id" text PRIMARY KEY NOT NULL,
	"franchise_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"href" text,
	"dedupe_key" text NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_alerts_dedupe" ON "franchise_alerts" USING btree ("franchise_id","dedupe_key");--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "branding" jsonb;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "meta_ad_account_id" text;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "meta_ads_synced_at" timestamp with time zone;
