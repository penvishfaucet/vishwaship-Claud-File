-- Internal Management Portal, Phase 1 hiring (docs/portal/01-plan.md, section 2.3).
-- Separate records and statuses for requisition, vacancy, application, interview, offer, signature, KYC and employment.
-- Additive only. Rollback: migrations/rollback/0083_team_hiring.down.sql (documented, never run automatically).

CREATE TABLE IF NOT EXISTS "requisitions" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"department_id" text NOT NULL REFERENCES "departments"("id"),
	"title" text NOT NULL,
	"headcount" integer DEFAULT 1 NOT NULL,
	"job_description" text DEFAULT '' NOT NULL,
	"employment_type" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"reporting_manager_id" text REFERENCES "users"("id"),
	"band_min_paise" bigint,
	"band_max_paise" bigint,
	"urgency" text DEFAULT 'normal' NOT NULL,
	"target_date" timestamp with time zone,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requisitions_number_unique" UNIQUE("number")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "requisitions_dept_status" ON "requisitions" ("department_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vacancies" (
	"id" text PRIMARY KEY NOT NULL,
	"requisition_id" text NOT NULL REFERENCES "requisitions"("id"),
	"department_id" text NOT NULL REFERENCES "departments"("id"),
	"title" text NOT NULL,
	"public_token" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"openings" integer DEFAULT 1 NOT NULL,
	"filled" integer DEFAULT 0 NOT NULL,
	"published_by" text,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "vacancies_public_token_unique" UNIQUE("public_token"),
	CONSTRAINT "vacancies_requisition_unique" UNIQUE("requisition_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vacancies_dept_status" ON "vacancies" ("department_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "candidates" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text REFERENCES "users"("id"),
	"name" text NOT NULL,
	"email" text,
	"mobile" text,
	"email_verified_at" timestamp with time zone,
	"mobile_verified_at" timestamp with time zone,
	"city" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidates_user_unique" UNIQUE("user_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "candidates_email" ON "candidates" ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "candidates_mobile" ON "candidates" ("mobile");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "applications" (
	"id" text PRIMARY KEY NOT NULL,
	"reference_id" text NOT NULL,
	"vacancy_id" text NOT NULL REFERENCES "vacancies"("id"),
	"department_id" text NOT NULL REFERENCES "departments"("id"),
	"candidate_id" text NOT NULL REFERENCES "candidates"("id"),
	"status" text DEFAULT 'received' NOT NULL,
	"source" text DEFAULT 'link' NOT NULL,
	"cv_file_id" text,
	"notice_period_days" integer,
	"expected_pay_paise" bigint,
	"current_job" text,
	"cover_note" text,
	"privacy_ack_at" timestamp with time zone,
	"duplicate_of" text,
	"assigned_to" text REFERENCES "users"("id"),
	"reject_reason_internal" text,
	"reject_message_candidate" text,
	"withdrawn_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_reference_unique" UNIQUE("reference_id"),
	CONSTRAINT "applications_vacancy_candidate_unique" UNIQUE("vacancy_id", "candidate_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "applications_dept_status" ON "applications" ("department_id", "status", "updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "applications_assigned" ON "applications" ("assigned_to", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "application_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL REFERENCES "applications"("id"),
	"author_user_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "application_notes_app" ON "application_notes" ("application_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "application_events" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL REFERENCES "applications"("id"),
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"event" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"actor_user_id" text,
	"actor_kind" text NOT NULL,
	"note" text,
	"candidate_visible" boolean DEFAULT false NOT NULL,
	"simulated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "application_events_app" ON "application_events" ("application_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "interviews" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL REFERENCES "applications"("id"),
	"department_id" text NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"title" text DEFAULT 'Interview' NOT NULL,
	"mode" text DEFAULT 'video' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"meeting_link" text,
	"location" text,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"reschedule_count" integer DEFAULT 0 NOT NULL,
	"reschedule_reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "interviews_app_round_uq" ON "interviews" ("application_id", "round") WHERE "status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "interviews_starts" ON "interviews" ("starts_at", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "interview_panel" (
	"interview_id" text NOT NULL REFERENCES "interviews"("id"),
	"user_id" text NOT NULL REFERENCES "users"("id"),
	CONSTRAINT "interview_panel_pk" PRIMARY KEY("interview_id", "user_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "interview_panel_user" ON "interview_panel" ("user_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorecard_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"department_id" text NOT NULL REFERENCES "departments"("id"),
	"name" text NOT NULL,
	"criteria" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scorecards" (
	"id" text PRIMARY KEY NOT NULL,
	"interview_id" text NOT NULL REFERENCES "interviews"("id"),
	"application_id" text NOT NULL,
	"interviewer_user_id" text NOT NULL REFERENCES "users"("id"),
	"template_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"ratings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"recommendation" text,
	"comments" text,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scorecards_interview_user_unique" UNIQUE("interview_id", "interviewer_user_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hiring_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL REFERENCES "applications"("id"),
	"decision" text NOT NULL,
	"summary" text NOT NULL,
	"decided_by" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hiring_decisions_application_unique" UNIQUE("application_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "perk_catalogue" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "perk_catalogue_key_unique" UNIQUE("key")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "offers" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL REFERENCES "applications"("id"),
	"department_id" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"template_type" text NOT NULL,
	"template_version" integer,
	"job_title" text NOT NULL,
	"pay_enc" text NOT NULL,
	"annual_ctc_paise_enc" text NOT NULL,
	"start_date" timestamp with time zone,
	"probation_months" integer,
	"notice_period_days" integer,
	"perks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"out_of_band" boolean DEFAULT false NOT NULL,
	"out_of_band_reason" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"terms_hash" text,
	"pdf_file_id" text,
	"expires_at" timestamp with time zone,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"decline_reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offers_application_version_unique" UNIQUE("application_id", "version")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offers_status" ON "offers" ("status", "expires_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "offer_links" (
	"id" text PRIMARY KEY NOT NULL,
	"offer_id" text NOT NULL REFERENCES "offers"("id"),
	"offer_version" integer NOT NULL,
	"token_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_links_token_unique" UNIQUE("token_hash")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offer_links_offer" ON "offer_links" ("offer_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signatures" (
	"id" text PRIMARY KEY NOT NULL,
	"offer_id" text NOT NULL REFERENCES "offers"("id"),
	"offer_version" integer NOT NULL,
	"application_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"document_sha256" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"simulated" boolean DEFAULT false NOT NULL,
	"signed_at" timestamp with time zone,
	"signed_file_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signatures_offer_version_unique" UNIQUE("offer_id", "offer_version")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signature_events" (
	"id" text PRIMARY KEY NOT NULL,
	"signature_id" text NOT NULL REFERENCES "signatures"("id"),
	"provider_event_id" text NOT NULL,
	"event" text NOT NULL,
	"payload_redacted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signature_events_provider_event_unique" UNIQUE("provider_event_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kyc_requirements" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"help" text DEFAULT '' NOT NULL,
	"required" boolean DEFAULT true NOT NULL,
	"employment_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mask_number" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "kyc_requirements_key_unique" UNIQUE("key")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kyc_submissions" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL REFERENCES "applications"("id"),
	"requirement_id" text NOT NULL REFERENCES "kyc_requirements"("id"),
	"attempt" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"file_id" text,
	"masked_number" text,
	"reviewer_user_id" text,
	"review_reason" text,
	"reupload_reason" text,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kyc_submissions_attempt_unique" UNIQUE("application_id", "requirement_id", "attempt")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kyc_submissions_status" ON "kyc_submissions" ("status", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "policy_acceptances" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL REFERENCES "applications"("id"),
	"template_key" text NOT NULL,
	"template_version" integer NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	CONSTRAINT "policy_acceptances_unique" UNIQUE("application_id", "template_key", "template_version")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employees" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_code" text NOT NULL,
	"user_id" text REFERENCES "users"("id"),
	"application_id" text REFERENCES "applications"("id"),
	"candidate_id" text REFERENCES "candidates"("id"),
	"department_id" text REFERENCES "departments"("id"),
	"manager_user_id" text REFERENCES "users"("id"),
	"job_title" text DEFAULT '' NOT NULL,
	"employment_type" text DEFAULT 'permanent' NOT NULL,
	"location" text,
	"status" text DEFAULT 'pending_joining' NOT NULL,
	"start_date" timestamp with time zone,
	"joined_at" timestamp with time zone,
	"deferred_to" timestamp with time zone,
	"status_reason" text,
	"source" text DEFAULT 'hiring' NOT NULL,
	"activated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_code_unique" UNIQUE("employee_code"),
	CONSTRAINT "employees_user_unique" UNIQUE("user_id"),
	CONSTRAINT "employees_application_unique" UNIQUE("application_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employees_dept_status" ON "employees" ("department_id", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_compensation" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL REFERENCES "employees"("id"),
	"effective_from" timestamp with time zone NOT NULL,
	"pay_enc" text NOT NULL,
	"annual_ctc_paise_enc" text NOT NULL,
	"offer_id" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_compensation_emp" ON "employee_compensation" ("employee_id", "effective_from");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employee_bank_details" (
	"employee_id" text PRIMARY KEY NOT NULL REFERENCES "employees"("id"),
	"details_enc" text NOT NULL,
	"account_masked" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "onboarding_checklists" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL REFERENCES "employees"("id"),
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_checklists_employee_unique" UNIQUE("employee_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_counters" (
	"key" text PRIMARY KEY NOT NULL,
	"value" integer DEFAULT 0 NOT NULL
);--> statement-breakpoint

-- Default pre-joining documents (owner decision 08 Dec 2026; editable in the portal).
INSERT INTO "kyc_requirements" ("id", "key", "name", "help", "required", "mask_number", "sort") VALUES
	('kreq_pan', 'pan', 'PAN card', 'A clear photo or PDF of your PAN card.', true, true, 1),
	('kreq_aadhaar', 'aadhaar', 'Aadhaar card', 'Only the last four digits are shown to our team.', true, true, 2),
	('kreq_bank', 'bank_proof', 'Bank proof', 'A cancelled cheque or the first page of your passbook.', true, true, 3),
	('kreq_photo', 'photo', 'Passport-size photo', 'A recent photo with a plain background.', true, false, 4),
	('kreq_address', 'address_proof', 'Address proof', 'Any one: electricity bill, rent agreement, passport or voter ID.', true, false, 5),
	('kreq_education', 'education', 'Highest education certificate', 'Your final mark sheet or degree certificate.', true, false, 6),
	('kreq_relieving', 'relieving_letter', 'Relieving letter', 'From your last employer. Skip if this is your first job.', false, false, 7)
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "perk_catalogue" ("id", "key", "name", "description") VALUES
	('perk_mobile', 'mobile_allowance', 'Mobile allowance', 'Monthly mobile bill support.'),
	('perk_travel', 'travel_allowance', 'Travel allowance', 'For field and client visits.'),
	('perk_health', 'health_cover', 'Health cover', 'As per the company health policy.'),
	('perk_incentive', 'performance_incentive', 'Performance incentive', 'As per the incentive policy of the department.')
ON CONFLICT DO NOTHING;
