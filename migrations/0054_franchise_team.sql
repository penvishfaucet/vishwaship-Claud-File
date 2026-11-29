-- Franchise team and access (owner 2026-11-29): Admin limits what a franchise may do (permissions, null = all);
-- the franchise owner adds staff logins with a role or picked permissions, never beyond the franchise's own.
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "permissions" jsonb;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "franchise_members" (
	"id" text PRIMARY KEY NOT NULL,
	"franchise_id" text NOT NULL REFERENCES "franchises"("id"),
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"invited_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchise_members_user" ON "franchise_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "franchise_members_franchise" ON "franchise_members" USING btree ("franchise_id");
