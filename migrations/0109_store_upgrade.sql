-- Store Builder upgrade (owner 2026-12-14): advanced variants, product gallery, Meta catalogue sync, Meta browser-event
-- mirror (Conversions API) and the marketing funnel. Additive only: new nullable columns / defaults and new tables.
-- Nothing existing is changed or deleted. Rollback: migrations/rollback/0109_store_upgrade.down.sql
ALTER TABLE "store_product_variants" ADD COLUMN IF NOT EXISTS "barcode" text;
--> statement-breakpoint
ALTER TABLE "store_product_variants" ADD COLUMN IF NOT EXISTS "images" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "store_product_variants" ADD COLUMN IF NOT EXISTS "length_mm" integer;
--> statement-breakpoint
ALTER TABLE "store_product_variants" ADD COLUMN IF NOT EXISTS "breadth_mm" integer;
--> statement-breakpoint
ALTER TABLE "store_product_variants" ADD COLUMN IF NOT EXISTS "height_mm" integer;
--> statement-breakpoint
ALTER TABLE "store_product_variants" ADD COLUMN IF NOT EXISTS "low_stock_at" integer;
--> statement-breakpoint
ALTER TABLE "store_product_variants" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "store_products" ADD COLUMN IF NOT EXISTS "option_styles" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "store_products" ADD COLUMN IF NOT EXISTS "image_alts" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "store_products" ADD COLUMN IF NOT EXISTS "brand" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "store_catalog_items" (
	"id" text PRIMARY KEY NOT NULL,
	"store_id" text NOT NULL,
	"org_id" text NOT NULL,
	"retailer_id" text NOT NULL,
	"product_id" text NOT NULL,
	"variant_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_error" text,
	"hash" text,
	"synced_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "store_catalog_items_rid" ON "store_catalog_items" USING btree ("store_id","retailer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_catalog_items_status" ON "store_catalog_items" USING btree ("store_id","status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "store_catalog_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"store_id" text NOT NULL,
	"org_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"ok" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_catalog_runs_store" ON "store_catalog_runs" USING btree ("store_id","started_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "store_meta_events" (
	"id" text PRIMARY KEY NOT NULL,
	"store_id" text NOT NULL,
	"org_id" text NOT NULL,
	"event_name" text NOT NULL,
	"event_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"payload" jsonb NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "store_meta_events_once" ON "store_meta_events" USING btree ("store_id","event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "store_meta_events_store" ON "store_meta_events" USING btree ("store_id","created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "store_funnel_daily" (
	"store_id" text NOT NULL,
	"day" text NOT NULL,
	"event" text NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "store_funnel_daily_pk" PRIMARY KEY("store_id","day","event")
);
