-- Phase 5, owner dashboard, hardening and launch readiness (docs/portal/01-plan.md, section 2.7).
-- Additive only: 2 new tables, 3 new indexes and 1 nullable column on candidates. No existing column or row changes.
-- Rollback: migrations/rollback/0088_team_owner.down.sql (documented, never run automatically).

-- one row per download from the team portal: who, what, with which filters, how many rows
CREATE TABLE IF NOT EXISTS "export_log" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"filters" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"row_count" integer NOT NULL DEFAULT 0,
	"truncated" boolean NOT NULL DEFAULT false,
	"outcome" text NOT NULL DEFAULT 'downloaded',
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_log_user_idx" ON "export_log" ("user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_log_created_idx" ON "export_log" ("created_at");
--> statement-breakpoint
-- one row each time the owner removes personal data that is past its keeping period (what kind, how much, why)
CREATE TABLE IF NOT EXISTS "retention_runs" (
	"id" text PRIMARY KEY,
	"kind" text NOT NULL,
	"cutoff_day" text NOT NULL,
	"counts" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"reason" text NOT NULL,
	"run_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
-- large-list pass: the candidate list is sorted by last change, expense lists by status
CREATE INDEX IF NOT EXISTS "applications_status_updated_idx" ON "applications" ("status", "updated_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expense_claims_status_idx" ON "expense_claims" ("status", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employees_status_idx" ON "employees" ("status");
--> statement-breakpoint
-- set when the owner removes a declined or withdrawn candidate's personal data after the keeping period
ALTER TABLE "candidates" ADD COLUMN IF NOT EXISTS "removed_at" timestamp with time zone;
