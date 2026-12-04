-- Owner 2026-12-04: delivery history from the courier partners' own records (our accounts' past shipments on the
-- Shipmozo / Shiprocket / Velocity panels, incl. those not booked through Vishwaship), for the risk ratio at booking.
-- Only what the ratio needs: AWB, delivery PIN, courier, final outcome, COD or not, and the buyer mobile as a hash.
CREATE TABLE IF NOT EXISTS "partner_shipments" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"awb" text NOT NULL,
	"pincode" text NOT NULL,
	"mobile_hash" text,
	"cod" boolean DEFAULT false NOT NULL,
	"carrier_key" text NOT NULL,
	"carrier_name" text NOT NULL,
	"outcome" text NOT NULL,
	"picked" boolean DEFAULT false NOT NULL,
	"booked_at" timestamp with time zone,
	"source" text NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_shipments_awb" ON "partner_shipments" USING btree ("provider","awb");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_shipments_pin" ON "partner_shipments" USING btree ("pincode");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_shipments_mobile" ON "partner_shipments" USING btree ("mobile_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipments_awb_only" ON "shipments" USING btree ("awb");
