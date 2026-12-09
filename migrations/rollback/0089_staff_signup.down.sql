-- Rollback of 0089_staff_signup.sql. Run by hand, after a backup. Never run automatically.
-- Loses: every sign-up form that was sent or filled in (the employees already approved stay).
-- Uploaded sign-up documents stay in private storage (rows in team_files with owner_type 'staff_signup').
DROP INDEX IF EXISTS "staff_signups_mobile_idx";
DROP INDEX IF EXISTS "staff_signups_status_idx";
DROP TABLE IF EXISTS "staff_signups";
DELETE FROM "team_role_permissions" WHERE "resource" = 'staff_signup';
DELETE FROM "pricing_settings" WHERE "key" IN ('team_permission_defaults_v5');
DELETE FROM "team_counters" WHERE "key" = 'staff_signup';
