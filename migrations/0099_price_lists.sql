-- Owner-named price lists (owner 2026-12-11): Admin → Pricing → Price lists. A margin % per courier partner, one
-- list is the default (= the provider defaults every new account, calculator, booking and rate PDF use), any list
-- can be activated on one account. The first "Standard" list is created by the app from today's defaults.
-- Additive only. Rollback: migrations/rollback/0099_price_lists.down.sql
CREATE TABLE IF NOT EXISTS "price_lists" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"margins" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "price_lists_one_default" ON "price_lists" ("is_default") WHERE "is_default" AND "archived_at" IS NULL;
