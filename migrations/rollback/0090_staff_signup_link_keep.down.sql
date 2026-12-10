-- Rollback of 0090_staff_signup_link_keep.sql. Run by hand, after a backup. Never run automatically.
-- Loses: the saved copy of each open sign-up link (links keep working; "Send email again" then makes a new link).
ALTER TABLE "staff_signups" DROP COLUMN IF EXISTS "token_enc";
