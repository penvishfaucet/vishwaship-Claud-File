-- Staff password rules (Amazon Data Protection Policy 1.4.1, owner 2026-12-24): when the password was last set, and the
-- hashes of earlier ones so they are not used again. Rollback: rollback/0136_staff_password_rules.down.sql
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_history" jsonb DEFAULT '[]'::jsonb NOT NULL;
