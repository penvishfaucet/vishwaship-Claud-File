-- Vishwaship CRM app (owner 2026-12-15): mobile Sales CRM + Admin Sales Control Centre on the same database.
-- Additive only (new tables, new nullable / defaulted columns). Rollback: rollback/0112_crm_app.down.sql
ALTER TABLE "staff_presence" ADD COLUMN IF NOT EXISTS "work_status" text;
--> statement-breakpoint
ALTER TABLE "staff_presence" ADD COLUMN IF NOT EXISTS "work_status_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "staff_presence" ADD COLUMN IF NOT EXISTS "work_status_note" text;
--> statement-breakpoint
ALTER TABLE "staff_presence" ADD COLUMN IF NOT EXISTS "current_lead_id" text;
--> statement-breakpoint
ALTER TABLE "staff_presence" ADD COLUMN IF NOT EXISTS "current_lead_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "staff_presence" ADD COLUMN IF NOT EXISTS "app_seen_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "staff_presence" ADD COLUMN IF NOT EXISTS "last_logout_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_status_log" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "status" text NOT NULL,
  "source" text DEFAULT 'self' NOT NULL,
  "note" text,
  "lead_id" text,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_status_log_user" ON "crm_status_log" ("user_id","started_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_notifications" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "category" text NOT NULL,
  "title" text NOT NULL,
  "body" text,
  "href" text,
  "dedupe_key" text,
  "read_at" timestamp with time zone,
  "pushed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "crm_notifications_dedupe" ON "crm_notifications" ("dedupe_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_notifications_user" ON "crm_notifications" ("user_id","created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_remarks" (
  "id" text PRIMARY KEY NOT NULL,
  "about" text DEFAULT 'employee' NOT NULL,
  "user_id" text NOT NULL,
  "lead_id" text,
  "instruction" text NOT NULL,
  "priority" text DEFAULT 'normal' NOT NULL,
  "due_at" timestamp with time zone,
  "status" text DEFAULT 'open' NOT NULL,
  "response" text,
  "responded_at" timestamp with time zone,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_remarks_user" ON "crm_remarks" ("user_id","status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_commitments" (
  "id" text PRIMARY KEY NOT NULL,
  "lead_id" text NOT NULL,
  "user_id" text NOT NULL,
  "kind" text DEFAULT 'other' NOT NULL,
  "details" text NOT NULL,
  "due_at" timestamp with time zone NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "done_at" timestamp with time zone,
  "delay_reason" text,
  "reminded_at" timestamp with time zone,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_commitments_user" ON "crm_commitments" ("user_id","status","due_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_commitments_lead" ON "crm_commitments" ("lead_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_bulk_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "by_user_id" text NOT NULL,
  "kind" text DEFAULT 'assign' NOT NULL,
  "spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "lead_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "plan" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "total" integer DEFAULT 0 NOT NULL,
  "done" integer DEFAULT 0 NOT NULL,
  "changed" integer DEFAULT 0 NOT NULL,
  "failed" integer DEFAULT 0 NOT NULL,
  "failed_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text DEFAULT 'running' NOT NULL,
  "error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "demo_status" text DEFAULT 'not_discussed' NOT NULL;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "demo_features" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "fu_first_due_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "fu_reschedules" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "crm_activities" ADD COLUMN IF NOT EXISTS "source" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_activities_by" ON "crm_activities" ("by_user_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_activities_kind_at" ON "crm_activities" ("kind","created_at");
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "platform" text;
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "purpose" text;
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "link" text;
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "actual_start_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "actual_end_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "verified_by" text DEFAULT 'manual' NOT NULL;
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "feedback" text;
--> statement-breakpoint
ALTER TABLE "crm_events" ADD COLUMN IF NOT EXISTS "demo_features" jsonb DEFAULT '[]'::jsonb NOT NULL;
