-- Franchise marketing (owner 2026-11-29): campaigns with tracked links / QR, leads with follow-up, the funnel
-- Lead -> Signup -> KYC approved -> First shipment -> Repeat, campaign spend, and each franchise's own Meta Lead Ads form.
CREATE TABLE IF NOT EXISTS "franchise_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"franchise_id" text NOT NULL REFERENCES "franchises"("id"),
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"channel" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_campaigns_slug" ON "franchise_campaigns" USING btree ("franchise_id","slug");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "franchise_leads" (
	"id" text PRIMARY KEY NOT NULL,
	"franchise_id" text NOT NULL REFERENCES "franchises"("id"),
	"campaign_id" text,
	"name" text DEFAULT '' NOT NULL,
	"mobile" text,
	"email" text,
	"city" text,
	"source" text NOT NULL,
	"meta_lead_id" text,
	"status" text DEFAULT 'new' NOT NULL,
	"org_id" text,
	"notes" text DEFAULT '' NOT NULL,
	"follow_up_on" timestamp with time zone,
	"assigned_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_leads_mobile" ON "franchise_leads" USING btree ("franchise_id","mobile") WHERE "mobile" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_leads_meta" ON "franchise_leads" USING btree ("meta_lead_id") WHERE "meta_lead_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "franchise_leads_fr_status" ON "franchise_leads" USING btree ("franchise_id","status");--> statement-breakpoint
ALTER TABLE "franchise_expenses" ADD COLUMN IF NOT EXISTS "campaign_id" text;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "franchise_campaign_id" text;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "meta_page_id" text;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "meta_token_enc" text;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "meta_page_name" text;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "meta_polled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "meta_error" text;
