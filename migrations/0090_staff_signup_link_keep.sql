-- Staff sign-up: keep the person's link (encrypted) so "Send email again" can resend the same link instead of
-- replacing it. Additive only. Rollback: migrations/rollback/0090_staff_signup_link_keep.down.sql
ALTER TABLE "staff_signups" ADD COLUMN IF NOT EXISTS "token_enc" text;
