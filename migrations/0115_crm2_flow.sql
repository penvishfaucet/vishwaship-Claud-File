-- Sales360 guided work / CRM 2.0 (owner 2026-12-16). Additive only: new nullable or defaulted columns and 3 new tables.
-- No existing column, customer or history row is changed or removed; only the new columns are filled. Rollback: rollback/0115_crm2_flow.down.sql
ALTER TABLE "crm_leads"
  ADD COLUMN IF NOT EXISTS "life" text,
  ADD COLUMN IF NOT EXISTS "life_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "life_hold" jsonb,
  ADD COLUMN IF NOT EXISTS "last_call_result" text,
  ADD COLUMN IF NOT EXISTS "na_streak" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "next_action" text,
  ADD COLUMN IF NOT EXISTS "next_note" text,
  ADD COLUMN IF NOT EXISTS "signup_link_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "review_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "intro_state" text,
  ADD COLUMN IF NOT EXISTS "intro_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "intro_note" text,
  ADD COLUMN IF NOT EXISTS "qual" jsonb DEFAULT '{}'::jsonb NOT NULL,
  ADD COLUMN IF NOT EXISTS "first_shipment_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "last_shipment_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "crm_leads" SET "last_call_result" = "last_call_outcome" WHERE "last_call_result" IS NULL AND "last_call_outcome" IS NOT NULL;
--> statement-breakpoint
UPDATE "crm_leads" SET "life_at" = now(), "life" = CASE WHEN "stage" = 'closed' THEN 'closed' WHEN "stage" IN ('potential', 'interested', 'recharge_pending', 'converted') THEN 'potential'
  WHEN "stage" = 'new' AND "first_contact_at" IS NULL THEN 'new' ELSE 'contacted' END WHERE "life" IS NULL AND "org_id" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_life" ON "crm_leads" ("assigned_to", "life");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_org" ON "crm_leads" ("org_id");
--> statement-breakpoint
ALTER TABLE "sales_reps" ADD COLUMN IF NOT EXISTS "team" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_work_sessions" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "day" text NOT NULL,
  "category" text DEFAULT 'all' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_work_sessions_user" ON "crm_work_sessions" ("user_id", "day");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_work_sessions_open" ON "crm_work_sessions" ("user_id") WHERE "status" <> 'ended';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_work_items" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" text NOT NULL REFERENCES "crm_work_sessions"("id"),
  "user_id" text NOT NULL,
  "lead_id" text NOT NULL REFERENCES "crm_leads"("id"),
  "pos" integer NOT NULL,
  "bucket" text NOT NULL,
  "state" text DEFAULT 'pending' NOT NULL,
  "reason" text,
  "opened_at" timestamp with time zone,
  "closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_work_items_lead" ON "crm_work_items" ("session_id", "lead_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_work_items_user" ON "crm_work_items" ("user_id", "closed_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_saves" (
  "key" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "lead_id" text NOT NULL,
  "result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
