-- Franchise incentive (owner 2026-11-29): Vishwaship may pay a franchise a fixed amount per delivered shipment on top of
-- its markup commission. It is its own line (kind = 'incentive') next to the markup line in franchise_commissions, so
-- statements, holds, voids and payouts work the same and reports keep markup and incentive apart.
ALTER TABLE "franchise_commissions" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'markup' NOT NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "franchise_commissions_shipment";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_commissions_shipment_kind" ON "franchise_commissions" USING btree ("shipment_id","kind");--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "incentive_per_shipment_paise" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "incentive_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "franchise_payouts" ADD COLUMN IF NOT EXISTS "incentive_paise" bigint DEFAULT 0 NOT NULL;
