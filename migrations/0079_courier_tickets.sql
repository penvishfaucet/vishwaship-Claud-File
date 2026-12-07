-- Courier Tickets (owner 2026-12-07): tickets Vishwaship raises with the booking partner (Velocity, Shipmozo,
-- Delhivery B2B/B2C, Shiprocket, Shipora X …) about one AWB, e-mailed to the partner's support address.
CREATE TABLE IF NOT EXISTS "courier_tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"shipment_id" text NOT NULL REFERENCES "shipments"("id"),
	"org_id" text NOT NULL,
	"provider" text NOT NULL,
	"partner_name" text NOT NULL,
	"awb" text,
	"issue" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"partner_ref" text,
	"sends" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_error" text,
	"created_by" text NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_tickets_number_unique" UNIQUE("number")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_tickets_shipment" ON "courier_tickets" ("shipment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_tickets_status_updated" ON "courier_tickets" ("status", "updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_tickets_provider" ON "courier_tickets" ("provider");
