-- Staff system (owner 2026-12-26): selfie in / out, leave and late rules, monthly salary, KYC, several roles per person.
-- Rollback: migrations/rollback/0140_staff_attendance.down.sql
ALTER TYPE "public"."staff_role" ADD VALUE IF NOT EXISTS 'manager';--> statement-breakpoint
ALTER TYPE "public"."staff_role" ADD VALUE IF NOT EXISTS 'marketing';--> statement-breakpoint
ALTER TYPE "public"."staff_role" ADD VALUE IF NOT EXISTS 'hr';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "extra_roles" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "in_photo" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "out_photo" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "in_via" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "out_via" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "in_note" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "out_note" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN IF NOT EXISTS "excused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_joinings" ADD COLUMN IF NOT EXISTS "attendance_from" text;--> statement-breakpoint
ALTER TABLE "staff_joinings" ADD COLUMN IF NOT EXISTS "last_day" text;--> statement-breakpoint
ALTER TABLE "staff_joinings" ADD COLUMN IF NOT EXISTS "kyc_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "staff_kyc" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id"),
  "data_enc" text,
  "files" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "note" text,
  "submitted_at" timestamp with time zone,
  "reviewed_by" text,
  "reviewed_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "staff_holidays" (
  "day" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "staff_pay_months" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "month" text NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "adjust_enc" text,
  "calc_enc" text,
  "closed_by" text,
  "closed_at" timestamp with time zone,
  "paid_by" text,
  "paid_at" timestamp with time zone,
  "paid_on" text,
  "payment_ref" text,
  "expense_id" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("user_id", "month")
);--> statement-breakpoint
-- Only the fixed-date holidays; the owner adds Holi, Diwali and the others with their dates.
INSERT INTO "staff_holidays" ("day", "name") VALUES
  ('2027-01-26', 'Republic Day'), ('2027-08-15', 'Independence Day'), ('2027-10-02', 'Gandhi Jayanti'), ('2027-12-25', 'Christmas')
ON CONFLICT ("day") DO NOTHING;
