-- Staff sign-up by link: the owner sends a link, the new person fills in their details, verifies their mobile,
-- uploads documents, signs the agreement and submits; the owner reviews and approves.
-- Additive only: 1 new table and 2 indexes. No existing table, column or row changes.
-- Rollback: migrations/rollback/0089_staff_signup.down.sql (documented, never run automatically).

CREATE TABLE IF NOT EXISTS "staff_signups" (
	"id" text PRIMARY KEY,
	"ref" text NOT NULL UNIQUE,
	"token_hash" text NOT NULL UNIQUE,
	"status" text NOT NULL DEFAULT 'invited',
	"invited_by" text NOT NULL,
	"department_id" text,
	"job_title" text NOT NULL DEFAULT '',
	"employment_type" text NOT NULL DEFAULT 'permanent',
	"expires_at" timestamp with time zone NOT NULL,
	"name" text NOT NULL DEFAULT '',
	"email" text,
	"mobile" text,
	"mobile_verified_at" timestamp with time zone,
	"mobile_verify_method" text,
	"data_enc" text,
	"sections_done" jsonb NOT NULL DEFAULT '[]'::jsonb,
	"agreement_version" integer,
	"agreement_sha256" text,
	"agreement_file_id" text,
	"signed_name" text,
	"signed_at" timestamp with time zone,
	"signed_ip" text,
	"signed_ua" text,
	"submitted_at" timestamp with time zone,
	"review_note" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"terms_enc" text,
	"employee_id" text,
	"user_id" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	"updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_signups_status_idx" ON "staff_signups" ("status", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_signups_mobile_idx" ON "staff_signups" ("mobile");
