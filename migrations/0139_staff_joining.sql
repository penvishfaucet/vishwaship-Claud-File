-- Staff joining (owner 2026-12-25): joining mail, pay terms, signed agreement, and an employee ID for every staff member.
-- Rollback: migrations/rollback/0139_staff_joining.down.sql
CREATE TABLE IF NOT EXISTS "staff_joinings" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id"),
  "terms_enc" text NOT NULL,
  "terms_sha256" text NOT NULL,
  "must_sign" boolean DEFAULT false NOT NULL,
  "mail_to" text,
  "mail_status" text DEFAULT 'not_sent' NOT NULL,
  "mail_error" text,
  "mail_count" integer DEFAULT 0 NOT NULL,
  "mailed_at" timestamp with time zone,
  "link_expires_at" timestamp with time zone,
  "opened_at" timestamp with time zone,
  "signed_at" timestamp with time zone,
  "agreement_id" text,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "staff_agreements" (
  "id" text PRIMARY KEY NOT NULL,
  "number" text NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "employee_code" text NOT NULL,
  "version" text NOT NULL,
  "terms_enc" text NOT NULL,
  "text_enc" text NOT NULL,
  "text_sha256" text NOT NULL,
  "pdf_enc" text NOT NULL,
  "pdf_sha256" text NOT NULL,
  "signed_name" text NOT NULL,
  "signed_at" timestamp with time zone NOT NULL,
  "ip" text,
  "user_agent" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "staff_agreements_number" ON "staff_agreements" ("number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_agreements_user" ON "staff_agreements" ("user_id", "signed_at");--> statement-breakpoint
-- Employee IDs for staff who have none yet, oldest first, in the same VS-0001 series the team portal uses.
INSERT INTO "team_counters" ("key", "value") VALUES ('employee', 0) ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint
UPDATE "team_counters" SET "value" = greatest("value", coalesce((SELECT max(substring("employee_code" from 4)::int) FROM "employees" WHERE "employee_code" ~ '^VS-[0-9]{1,8}$'), 0)) WHERE "key" = 'employee';--> statement-breakpoint
INSERT INTO "employees" ("id", "employee_code", "user_id", "status", "source", "joined_at")
SELECT 'emp_' || md5(x."id"), 'VS-' || lpad(x."n"::text, greatest(4, length(x."n"::text)), '0'), x."id", CASE WHEN x."active" THEN 'active' ELSE 'exited' END, 'existing_staff', x."created_at"
FROM (SELECT u."id", u."active", u."created_at", c."value" + row_number() OVER (ORDER BY u."created_at", u."id") AS "n"
      FROM "users" u CROSS JOIN "team_counters" c
      WHERE c."key" = 'employee' AND u."kind" = 'staff' AND NOT EXISTS (SELECT 1 FROM "employees" e WHERE e."user_id" = u."id")) x;--> statement-breakpoint
UPDATE "team_counters" SET "value" = greatest("value", coalesce((SELECT max(substring("employee_code" from 4)::int) FROM "employees" WHERE "employee_code" ~ '^VS-[0-9]{1,8}$'), 0)) WHERE "key" = 'employee';
