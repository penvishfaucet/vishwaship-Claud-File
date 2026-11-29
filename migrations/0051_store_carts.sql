-- Abandoned cart recovery (owner 2026-11-29): an Online Store buyer who ticked "WhatsApp updates & offers" at checkout
-- has their cart kept on the server, so a reminder can bring them back. One row per store and mobile; the WhatsApp
-- consent (and a later STOP) lives here too, so marketing messages only ever go to buyers who said yes.
CREATE TABLE IF NOT EXISTS "store_carts" (
	"id" text PRIMARY KEY NOT NULL,
	"store_id" text NOT NULL,
	"org_id" text NOT NULL,
	"mobile" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"value_paise" bigint DEFAULT 0 NOT NULL,
	"wa_opt_in" boolean DEFAULT false NOT NULL,
	"opt_in_at" timestamp with time zone,
	"wa_opt_out_at" timestamp with time zone,
	"token" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"reminders_sent" integer DEFAULT 0 NOT NULL,
	"last_reminder_at" timestamp with time zone,
	"ordered_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "store_carts_store_mobile" ON "store_carts" USING btree ("store_id","mobile");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "store_carts_token" ON "store_carts" USING btree ("token");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_carts_due" ON "store_carts" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_carts_mobile" ON "store_carts" USING btree ("mobile");
