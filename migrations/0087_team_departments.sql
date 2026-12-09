-- Phase 4, department workspaces (docs/portal/01-plan.md, section 2.6).
-- Additive only: 15 new tables and 14 nullable columns on crm_leads. No existing column changes type or meaning.
-- Rollback: migrations/rollback/0087_team_departments.down.sql (documented, never run automatically).

CREATE TABLE IF NOT EXISTS "probation_reviews" (
	"id" text PRIMARY KEY,
	"employee_id" text NOT NULL,
	"due_day" text NOT NULL,
	"status" text NOT NULL DEFAULT 'due',
	"reviewer_user_id" text,
	"rating" integer,
	"notes" text,
	"extended_to" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "probation_reviews_employee_due_unique" ON "probation_reviews" ("employee_id", "due_day");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_exits" (
	"id" text PRIMARY KEY,
	"employee_id" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL DEFAULT '',
	"notice_day" text,
	"last_working_day" text NOT NULL,
	"status" text NOT NULL DEFAULT 'requested',
	"handover_to_user_id" text,
	"handover_note" text,
	"tasks_moved" integer NOT NULL DEFAULT 0,
	"calls_moved" integer NOT NULL DEFAULT 0,
	"approvals_moved" integer NOT NULL DEFAULT 0,
	"requested_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"completed_by" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_exits_employee_idx" ON "employee_exits" ("employee_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "campaigns" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"channel" text NOT NULL,
	"objective" text NOT NULL DEFAULT '',
	"start_day" text NOT NULL,
	"end_day" text,
	"status" text NOT NULL DEFAULT 'planned',
	"owner_user_id" text,
	"utm_source" text NOT NULL,
	"utm_medium" text NOT NULL DEFAULT '',
	"utm_campaign" text NOT NULL,
	"approved_budget_paise" bigint NOT NULL DEFAULT 0,
	"notes" text,
	"created_by" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "campaigns_utm_unique" ON "campaigns" ("utm_campaign");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "campaign_creatives" (
	"id" text PRIMARY KEY,
	"campaign_id" text NOT NULL,
	"title" text NOT NULL,
	"link" text,
	"file_id" text,
	"version" integer NOT NULL DEFAULT 1,
	"status" text NOT NULL DEFAULT 'pending',
	"submitted_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "campaign_creatives_campaign_idx" ON "campaign_creatives" ("campaign_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "campaign_budget_requests" (
	"id" text PRIMARY KEY,
	"campaign_id" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reason" text NOT NULL DEFAULT '',
	"status" text NOT NULL DEFAULT 'pending',
	"requested_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "campaign_budget_requests_campaign_idx" ON "campaign_budget_requests" ("campaign_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "campaign_spend" (
	"id" text PRIMARY KEY,
	"campaign_id" text NOT NULL,
	"day" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"note" text,
	"recorded_by" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "campaign_spend_campaign_idx" ON "campaign_spend" ("campaign_id", "day");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lead_sources" (
	"key" text PRIMARY KEY,
	"label" text NOT NULL,
	"channel" text NOT NULL DEFAULT 'other',
	"active" boolean NOT NULL DEFAULT true
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payroll_runs" (
	"id" text PRIMARY KEY,
	"period" text NOT NULL,
	"status" text NOT NULL DEFAULT 'draft',
	"version" integer NOT NULL DEFAULT 1,
	"headcount" integer NOT NULL DEFAULT 0,
	"totals_enc" text,
	"inputs_flow_id" text,
	"prepared_by" text,
	"submitted_at" timestamp with time zone,
	"checked_by" text,
	"checked_at" timestamp with time zone,
	"check_note" text,
	"released_by" text,
	"released_at" timestamp with time zone,
	"payslips_at" timestamp with time zone,
	"paid_by" text,
	"paid_at" timestamp with time zone,
	"payment_ref" text,
	"note" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_runs_period_unique" ON "payroll_runs" ("period");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payroll_lines" (
	"id" text PRIMARY KEY,
	"run_id" text NOT NULL,
	"employee_id" text NOT NULL,
	"user_id" text,
	"working_days" integer NOT NULL DEFAULT 0,
	"payable_half_days" integer NOT NULL DEFAULT 0,
	"amounts_enc" text NOT NULL,
	"payslip_file_id" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_lines_run_employee_unique" ON "payroll_lines" ("run_id", "employee_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "expense_claims" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"employee_id" text,
	"department_id" text,
	"day" text NOT NULL,
	"category" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"note" text NOT NULL DEFAULT '',
	"file_id" text,
	"status" text NOT NULL DEFAULT 'pending',
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"paid_by" text,
	"paid_at" timestamp with time zone,
	"payment_ref" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expense_claims_user_idx" ON "expense_claims" ("user_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payables" (
	"id" text PRIMARY KEY,
	"vendor" text NOT NULL,
	"reference" text NOT NULL DEFAULT '',
	"category" text NOT NULL DEFAULT 'other',
	"amount_paise" bigint NOT NULL,
	"due_day" text,
	"status" text NOT NULL DEFAULT 'pending',
	"note" text,
	"created_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"paid_by" text,
	"paid_at" timestamp with time zone,
	"payment_ref" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payables_status_idx" ON "payables" ("status", "due_day");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sales_quotes" (
	"id" text PRIMARY KEY,
	"number" text NOT NULL,
	"lead_id" text NOT NULL,
	"title" text NOT NULL,
	"offer_text" text NOT NULL DEFAULT '',
	"markup_bps" integer,
	"valid_until" text,
	"status" text NOT NULL DEFAULT 'draft',
	"rate_exception_id" text,
	"lost_reason" text,
	"created_by" text,
	"sent_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sales_quotes_number_unique" ON "sales_quotes" ("number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_quotes_lead_idx" ON "sales_quotes" ("lead_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rate_exceptions" (
	"id" text PRIMARY KEY,
	"lead_id" text,
	"org_id" text,
	"quote_id" text,
	"standard_markup_bps" integer NOT NULL,
	"requested_markup_bps" integer NOT NULL,
	"expected_monthly_shipments" integer NOT NULL DEFAULT 0,
	"reason" text NOT NULL,
	"status" text NOT NULL DEFAULT 'pending',
	"version" integer NOT NULL DEFAULT 1,
	"requested_by" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rate_exceptions_lead_idx" ON "rate_exceptions" ("lead_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "account_handoffs" (
	"id" text PRIMARY KEY,
	"lead_id" text NOT NULL,
	"org_id" text,
	"sales_user_id" text,
	"status" text NOT NULL DEFAULT 'open',
	"summary" text NOT NULL DEFAULT '',
	"discovery" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"created_by" text,
	"linked_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_handoffs_lead_unique" ON "account_handoffs" ("lead_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "dept_flows" (
	"id" text PRIMARY KEY,
	"flow" text NOT NULL,
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"title" text NOT NULL DEFAULT '',
	"from_department" text,
	"to_department" text,
	"owner_user_id" text,
	"owner_role" text,
	"status" text NOT NULL DEFAULT 'open',
	"sla_due_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"attempts" integer NOT NULL DEFAULT 1,
	"last_error" text,
	"escalated_at" timestamp with time zone,
	"started_by" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dept_flows_record_unique" ON "dept_flows" ("flow", "record_type", "record_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dept_flows_status_idx" ON "dept_flows" ("status", "sla_due_at");
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "campaign_id" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "utm_source" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "utm_medium" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "utm_campaign" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "source_key" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "segment" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "lanes" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "monthly_shipments" integer;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "avg_weight_grams" integer;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "cod_need" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "lost_reason" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "qualified_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "qualified_by" text;
--> statement-breakpoint
ALTER TABLE "crm_leads" ADD COLUMN IF NOT EXISTS "handed_off_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crm_leads_campaign_idx" ON "crm_leads" ("campaign_id");
--> statement-breakpoint
INSERT INTO "lead_sources" ("key", "label", "channel") VALUES
	('unknown', 'Unknown source', 'other'),
	('meta_form', 'Meta lead form', 'paid_social'),
	('whatsapp', 'WhatsApp', 'messaging'),
	('instagram', 'Instagram', 'social'),
	('website', 'Website', 'web'),
	('call', 'Phone call', 'phone'),
	('referral', 'Referral', 'referral'),
	('manual', 'Added by hand', 'other'),
	('google_ads', 'Google Ads', 'paid_search'),
	('email', 'Email', 'email'),
	('event', 'Event or exhibition', 'offline')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- the Phase 1 placeholder rule is delivered in this phase: switch it on where an admin has not changed it
UPDATE "automation_rules" SET "trigger_config" = '{"source":"lead_follow_up"}'::jsonb, "action_type" = 'remind', "enabled" = true,
	"description" = 'Remind the salesperson on the day a lead''s follow-up is due.', "updated_at" = now() WHERE "key" = 'lead_follow_up_reminder' AND "action_type" = 'later_phase';
--> statement-breakpoint
-- a salary for a person who has none on record (existing staff), or a change of salary: proposed by HR, approved by the owner
CREATE TABLE IF NOT EXISTS "salary_changes" (
	"id" text PRIMARY KEY,
	"employee_id" text NOT NULL,
	"effective_day" text NOT NULL,
	"annual_ctc_paise_enc" text NOT NULL,
	"reason" text NOT NULL,
	"status" text NOT NULL DEFAULT 'pending',
	"requested_by" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "salary_changes_employee_idx" ON "salary_changes" ("employee_id", "status");
