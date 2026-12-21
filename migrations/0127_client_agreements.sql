-- Client Services Agreement signed online by the customer (owner 2026-12-22). New table and number series only; nothing existing changes.
-- One row per customer and agreement version. Rows are never edited: agreement_text is the exact text accepted, pdf_base64 the signed copy.
-- Rollback: rollback/0127_client_agreements.down.sql
CREATE SEQUENCE IF NOT EXISTS "client_agreement_no" START 1;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_agreements" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"org_id" text NOT NULL REFERENCES "orgs"("id"),
	"version" text NOT NULL,
	"party" jsonb NOT NULL,
	"declarations" jsonb NOT NULL,
	"agreement_text" text NOT NULL,
	"text_sha256" text NOT NULL,
	"pdf_base64" text NOT NULL,
	"pdf_sha256" text NOT NULL,
	"signed_by_user_id" text NOT NULL,
	"signed_name" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"ip" text,
	"user_agent" text,
	"evidence" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_agreements_number" ON "client_agreements" ("number");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_agreements_org_version" ON "client_agreements" ("org_id", "version");
