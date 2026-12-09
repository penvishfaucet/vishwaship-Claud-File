-- Internal Management Portal, Phase 2 daily work (docs/portal/01-plan.md, section 2.4).
-- Tasks, recurring templates, calls, attendance, leave, announcements, employee requests, payslips, staffing requests.
-- Additive only. Rollback: migrations/rollback/0085_team_daily_work.down.sql (documented, never run automatically).

CREATE TABLE IF NOT EXISTS "task_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"department_id" text REFERENCES "departments"("id"),
	"role_key" text,
	"recurrence" text NOT NULL,
	"weekday" integer,
	"month_day" integer,
	"due_hour" integer DEFAULT 18 NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"assign_mode" text DEFAULT 'each' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"department_id" text REFERENCES "departments"("id"),
	"owner_user_id" text REFERENCES "users"("id"),
	"created_by" text REFERENCES "users"("id"),
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"due_at" timestamp with time zone,
	"sla_due_at" timestamp with time zone,
	"source" text DEFAULT 'manual' NOT NULL,
	"template_id" text REFERENCES "task_templates"("id"),
	"period_key" text,
	"related_type" text,
	"related_id" text,
	"dedupe_key" text,
	"escalated_at" timestamp with time zone,
	"escalation_count" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"completed_by" text REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_number_unique" UNIQUE("number")
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tasks_template_period_uq" ON "tasks" ("template_id", COALESCE("owner_user_id", ''), "period_key") WHERE "template_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tasks_dedupe_uq" ON "tasks" ("dedupe_key") WHERE "dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_owner_status_idx" ON "tasks" ("owner_user_id", "status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_department_status_idx" ON "tasks" ("department_id", "status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_due_idx" ON "tasks" ("due_at") WHERE "status" IN ('open', 'in_progress', 'blocked');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_checklist_items" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL REFERENCES "tasks"("id") ON DELETE CASCADE,
	"label" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"done_by" text REFERENCES "users"("id"),
	"done_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_checklist_task_idx" ON "task_checklist_items" ("task_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL REFERENCES "tasks"("id") ON DELETE CASCADE,
	"author_user_id" text REFERENCES "users"("id"),
	"kind" text DEFAULT 'comment' NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_comments_task_idx" ON "task_comments" ("task_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "task_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL REFERENCES "tasks"("id") ON DELETE CASCADE,
	"file_id" text NOT NULL REFERENCES "team_files"("id"),
	"file_name" text NOT NULL,
	"uploaded_by" text REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "calls" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text DEFAULT 'general' NOT NULL,
	"subject" text NOT NULL,
	"contact_name" text DEFAULT '' NOT NULL,
	"assignee_user_id" text NOT NULL REFERENCES "users"("id"),
	"department_id" text REFERENCES "departments"("id"),
	"scheduled_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"outcome" text,
	"notes" text,
	"related_type" text,
	"related_id" text,
	"parent_call_id" text REFERENCES "calls"("id"),
	"dedupe_key" text,
	"created_by" text REFERENCES "users"("id"),
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "calls_follow_up_uq" ON "calls" ("parent_call_id") WHERE "parent_call_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "calls_dedupe_uq" ON "calls" ("dedupe_key") WHERE "dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calls_assignee_idx" ON "calls" ("assignee_user_id", "status", "scheduled_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance_days" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text REFERENCES "employees"("id"),
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"day" text NOT NULL,
	"check_in_at" timestamp with time zone,
	"check_out_at" timestamp with time zone,
	"status" text DEFAULT 'present' NOT NULL,
	"source" text DEFAULT 'self' NOT NULL,
	"note" text,
	"corrected_by" text REFERENCES "users"("id"),
	"corrected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_days_user_day_unique" UNIQUE("user_id", "day")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_days_day_idx" ON "attendance_days" ("day");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "leave_types" (
	"key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"annual_days" integer DEFAULT 0 NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);--> statement-breakpoint
INSERT INTO "leave_types" ("key", "name", "annual_days", "paid") VALUES
	('casual', 'Casual leave', 12, true),
	('sick', 'Sick leave', 12, true),
	('unpaid', 'Leave without pay', 0, false)
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "leave_balances" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"leave_type" text NOT NULL REFERENCES "leave_types"("key"),
	"year" integer NOT NULL,
	"entitled_half_days" integer DEFAULT 0 NOT NULL,
	"used_half_days" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "leave_balances_unique" UNIQUE("user_id", "leave_type", "year")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "leave_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text REFERENCES "employees"("id"),
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"leave_type" text NOT NULL REFERENCES "leave_types"("key"),
	"from_day" text NOT NULL,
	"to_day" text NOT NULL,
	"half_day" boolean DEFAULT false NOT NULL,
	"half_days" integer NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"is_exception" boolean DEFAULT false NOT NULL,
	"exception_reason" text,
	"decided_by" text REFERENCES "users"("id"),
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leave_requests_user_idx" ON "leave_requests" ("user_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "announcements" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"department_id" text REFERENCES "departments"("id"),
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"created_by" text REFERENCES "users"("id"),
	"withdrawn_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text REFERENCES "employees"("id"),
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"handler_user_id" text REFERENCES "users"("id"),
	"response" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_policy_acks" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL REFERENCES "employees"("id"),
	"template_key" text NOT NULL,
	"template_version" integer NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_policy_acks_unique" UNIQUE("employee_id", "template_key", "template_version")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payslips" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL REFERENCES "employees"("id"),
	"period" text NOT NULL,
	"file_id" text NOT NULL REFERENCES "team_files"("id"),
	"uploaded_by" text REFERENCES "users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payslips_employee_period_unique" UNIQUE("employee_id", "period")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "staffing_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"kind" text NOT NULL,
	"department_id" text NOT NULL REFERENCES "departments"("id"),
	"vacancy_id" text REFERENCES "vacancies"("id"),
	"employee_id" text REFERENCES "employees"("id"),
	"application_id" text REFERENCES "applications"("id"),
	"person_name" text DEFAULT '' NOT NULL,
	"person_contact" text,
	"role_title" text NOT NULL,
	"reporting_manager_id" text REFERENCES "users"("id"),
	"location" text DEFAULT '' NOT NULL,
	"requested_role_key" text DEFAULT 'department_staff' NOT NULL,
	"requested_access_note" text DEFAULT '' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"requested_by" text NOT NULL REFERENCES "users"("id"),
	"hr_user_id" text REFERENCES "users"("id"),
	"hr_note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staffing_requests_number_unique" UNIQUE("number")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_digests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL REFERENCES "users"("id"),
	"kind" text NOT NULL,
	"day" text NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_digests_unique" UNIQUE("user_id", "kind", "day")
);--> statement-breakpoint
-- The three Phase 2 automation rules were created switched off in Phase 1 (if anyone opened the portal). Point them at
-- their real triggers. Rules an admin has already changed (action_type no longer 'later_phase') are left alone.
UPDATE "automation_rules" SET "trigger_config" = '{"source":"recurring_tasks","hourIst":6}'::jsonb, "action_type" = 'create_tasks', "enabled" = true,
	"description" = 'Create each person''s repeating tasks (daily, weekly, monthly) from the task templates.'
	WHERE "key" = 'recurring_daily_tasks' AND "action_type" = 'later_phase';--> statement-breakpoint
UPDATE "automation_rules" SET "trigger_config" = '{"source":"task_overdue","graceHours":0,"repeatDays":3}'::jsonb, "action_type" = 'escalate', "enabled" = true,
	"description" = 'Tell the owner and their manager when a task passes its due time.'
	WHERE "key" = 'overdue_task_escalation' AND "action_type" = 'later_phase';--> statement-breakpoint
UPDATE "automation_rules" SET "trigger_config" = '{"source":"manager_digest","morningHourIst":9,"eveningHourIst":19}'::jsonb, "action_type" = 'digest', "enabled" = true,
	"description" = 'A morning digest and an end-of-day summary for each manager.'
	WHERE "key" = 'manager_daily_digest' AND "action_type" = 'later_phase';
