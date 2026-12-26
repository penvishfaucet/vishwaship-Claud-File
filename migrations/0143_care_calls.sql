-- Customer care phone line (owner 2026-12-27): one row per incoming call. Rollback: migrations/rollback/0143_care_calls.down.sql
CREATE TABLE IF NOT EXISTS "care_calls" (
  "id" text PRIMARY KEY NOT NULL,
  "call_uuid" text NOT NULL,
  "mobile" text DEFAULT '' NOT NULL,
  "name" text,
  "org_id" text,
  "topic" text,
  "status" text DEFAULT 'live' NOT NULL,
  "closed" boolean DEFAULT false NOT NULL,
  "agent" text,
  "seconds" integer,
  "record_url" text,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "answered_at" timestamp with time zone,
  "ended_at" timestamp with time zone,
  "back_at" timestamp with time zone,
  "back_by" text,
  "back_note" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "care_calls_uuid" ON "care_calls" ("call_uuid");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "care_calls_status" ON "care_calls" ("status","started_at");
