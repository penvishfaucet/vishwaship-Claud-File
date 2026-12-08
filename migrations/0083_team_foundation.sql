-- Internal Management Portal, Phase 1 foundation (docs/portal/01-plan.md, sections 2.1 and 2.2).
-- Additive only: new tables, three nullable columns on audit_log, and append-only triggers.
-- Rollback: migrations/rollback/0082_team_foundation.down.sql (documented, never run automatically).

CREATE TABLE IF NOT EXISTS "departments" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"manager_user_id" text REFERENCES "users"("id"),
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "departments_key_unique" UNIQUE("key")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_roles" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_roles_key_unique" UNIQUE("key")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_role_permissions" (
	"id" text PRIMARY KEY NOT NULL,
	"role_id" text NOT NULL REFERENCES "team_roles"("id"),
	"resource" text NOT NULL,
	"action" text NOT NULL,
	"scope" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "team_role_permissions_uq" ON "team_role_permissions" ("role_id", "resource", "action");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_user_roles" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"role_id" text NOT NULL REFERENCES "team_roles"("id"),
	"department_id" text REFERENCES "departments"("id"),
	"granted_by" text,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"reason" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "team_user_roles_active_uq" ON "team_user_roles" ("user_id", "role_id", COALESCE("department_id", '')) WHERE "revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_user_roles_user" ON "team_user_roles" ("user_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_field_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"field" text NOT NULL,
	"granted_by" text NOT NULL,
	"reason" text NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "team_field_grants_active_uq" ON "team_field_grants" ("user_id", "field") WHERE "revoked_at" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_sensitive_views" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"field" text NOT NULL,
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_sensitive_views_record" ON "team_sensitive_views" ("record_type", "record_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_step_ups" (
	"session_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"method" text NOT NULL,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "approval_thresholds" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"department_id" text REFERENCES "departments"("id"),
	"max_paise" bigint NOT NULL,
	"approver_role" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "approval_thresholds_uq" ON "approval_thresholds" ("kind", COALESCE("department_id", ''), "approver_role");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "delegations" (
	"id" text PRIMARY KEY NOT NULL,
	"from_user_id" text NOT NULL REFERENCES "users"("id"),
	"to_user_id" text NOT NULL REFERENCES "users"("id"),
	"scope" text NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone,
	"reason" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "manager_appointments" (
	"id" text PRIMARY KEY NOT NULL,
	"department_id" text NOT NULL REFERENCES "departments"("id"),
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"appointed_by" text NOT NULL,
	"from_at" timestamp with time zone DEFAULT now() NOT NULL,
	"to_at" timestamp with time zone,
	"reason" text
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "manager_appointments_current_uq" ON "manager_appointments" ("department_id") WHERE "to_at" IS NULL;--> statement-breakpoint

-- ---------- shared engines ----------
CREATE TABLE IF NOT EXISTS "domain_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actor_user_id" text,
	"dispatched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "domain_events_pending" ON "domain_events" ("created_at") WHERE "dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "domain_events_record" ON "domain_events" ("record_type", "record_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "automation_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"trigger_type" text NOT NULL,
	"trigger_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"action_type" text NOT NULL,
	"action_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_rules_key_unique" UNIQUE("key")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "automation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"rule_id" text NOT NULL REFERENCES "automation_rules"("id"),
	"event_id" text,
	"record_type" text,
	"record_id" text,
	"dedupe_key" text NOT NULL,
	"status" text NOT NULL,
	"result" jsonb,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "automation_runs_dedupe_unique" UNIQUE("dedupe_key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automation_runs_rule_started" ON "automation_runs" ("rule_id", "started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "automation_runs_status" ON "automation_runs" ("status", "started_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"event_key" text NOT NULL,
	"template_key" text NOT NULL,
	"channel" text NOT NULL,
	"recipient_user_id" text,
	"recipient_address" text,
	"recipient_masked" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"mode" text DEFAULT 'mock' NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"provider_message_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"record_type" text,
	"record_id" text,
	"read_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_notifications_dedupe_unique" UNIQUE("dedupe_key")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_notifications_status" ON "team_notifications" ("status", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_notifications_user" ON "team_notifications" ("recipient_user_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_notifications_record" ON "team_notifications" ("record_type", "record_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"channel" text NOT NULL,
	"kind" text DEFAULT 'message' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"variables" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "team_templates_uq" ON "team_templates" ("key", "channel", "version");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_files" (
	"id" text PRIMARY KEY NOT NULL,
	"storage_key" text NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"kind" text NOT NULL,
	"sensitivity" text DEFAULT 'private' NOT NULL,
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"uploaded_by" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_files_owner" ON "team_files" ("owner_type", "owner_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_file_access" (
	"id" text PRIMARY KEY NOT NULL,
	"file_id" text NOT NULL REFERENCES "team_files"("id"),
	"user_id" text NOT NULL,
	"user_kind" text NOT NULL,
	"purpose" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_file_access_file" ON "team_file_access" ("file_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"record_version" integer DEFAULT 1 NOT NULL,
	"department_id" text,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"amount_paise" bigint,
	"requested_by" text NOT NULL,
	"owner_user_id" text,
	"owner_role" text NOT NULL,
	"due_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "approvals_pending_uq" ON "approvals" ("record_type", "record_id", "record_version", "kind") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approvals_status_due" ON "approvals" ("status", "due_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approvals_record" ON "approvals" ("record_type", "record_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "approval_events" (
	"id" text PRIMARY KEY NOT NULL,
	"approval_id" text NOT NULL REFERENCES "approvals"("id"),
	"actor_user_id" text,
	"action" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approval_events_approval" ON "approval_events" ("approval_id", "created_at");--> statement-breakpoint

-- ---------- audit: before / after / reason, append-only ----------
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "before" jsonb;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "after" jsonb;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN IF NOT EXISTS "reason" text;--> statement-breakpoint
CREATE OR REPLACE FUNCTION team_append_only() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION '% is append-only: rows cannot be changed or deleted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "audit_log_append_only" ON "audit_log";--> statement-breakpoint
CREATE TRIGGER "audit_log_append_only" BEFORE UPDATE OR DELETE ON "audit_log" FOR EACH ROW EXECUTE FUNCTION team_append_only();--> statement-breakpoint
DROP TRIGGER IF EXISTS "team_sensitive_views_append_only" ON "team_sensitive_views";--> statement-breakpoint
CREATE TRIGGER "team_sensitive_views_append_only" BEFORE UPDATE OR DELETE ON "team_sensitive_views" FOR EACH ROW EXECUTE FUNCTION team_append_only();--> statement-breakpoint
DROP TRIGGER IF EXISTS "team_file_access_append_only" ON "team_file_access";--> statement-breakpoint
CREATE TRIGGER "team_file_access_append_only" BEFORE UPDATE OR DELETE ON "team_file_access" FOR EACH ROW EXECUTE FUNCTION team_append_only();--> statement-breakpoint
DROP TRIGGER IF EXISTS "approval_events_append_only" ON "approval_events";--> statement-breakpoint
CREATE TRIGGER "approval_events_append_only" BEFORE UPDATE OR DELETE ON "approval_events" FOR EACH ROW EXECUTE FUNCTION team_append_only();--> statement-breakpoint

-- ---------- fixed reference rows ----------
INSERT INTO "departments" ("id", "key", "name") VALUES
	('dep_hr', 'hr', 'HR'), ('dep_marketing', 'marketing', 'Marketing'), ('dep_finance', 'finance', 'Finance'), ('dep_sales', 'sales', 'Sales')
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "team_roles" ("id", "key", "name", "system") VALUES
	('trole_super_admin', 'super_admin', 'Super Admin', true),
	('trole_hr_manager', 'hr_manager', 'HR Manager', true),
	('trole_department_manager', 'department_manager', 'Department Manager', true),
	('trole_hr_staff', 'hr_staff', 'HR Staff', true),
	('trole_interviewer', 'interviewer', 'Interviewer', true),
	('trole_finance_manager', 'finance_manager', 'Finance Manager', true),
	('trole_finance_staff', 'finance_staff', 'Finance Staff', true),
	('trole_department_staff', 'department_staff', 'Department Staff', true)
ON CONFLICT DO NOTHING;
