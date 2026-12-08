-- Rollback for 0082_team_foundation.sql. NEVER run automatically. Run by hand, on a database backup first, only after
-- rolling back any later migration (0084 before 0083). All portal data in these tables is lost.
BEGIN;
DROP TRIGGER IF EXISTS "audit_log_append_only" ON "audit_log";
ALTER TABLE "audit_log" DROP COLUMN IF EXISTS "before";
ALTER TABLE "audit_log" DROP COLUMN IF EXISTS "after";
ALTER TABLE "audit_log" DROP COLUMN IF EXISTS "reason";
DROP TABLE IF EXISTS "approval_events" CASCADE;
DROP TABLE IF EXISTS "approvals" CASCADE;
DROP TABLE IF EXISTS "team_file_access" CASCADE;
DROP TABLE IF EXISTS "team_files" CASCADE;
DROP TABLE IF EXISTS "team_templates" CASCADE;
DROP TABLE IF EXISTS "team_notifications" CASCADE;
DROP TABLE IF EXISTS "automation_runs" CASCADE;
DROP TABLE IF EXISTS "automation_rules" CASCADE;
DROP TABLE IF EXISTS "domain_events" CASCADE;
DROP TABLE IF EXISTS "manager_appointments" CASCADE;
DROP TABLE IF EXISTS "delegations" CASCADE;
DROP TABLE IF EXISTS "approval_thresholds" CASCADE;
DROP TABLE IF EXISTS "team_step_ups" CASCADE;
DROP TABLE IF EXISTS "team_sensitive_views" CASCADE;
DROP TABLE IF EXISTS "team_field_grants" CASCADE;
DROP TABLE IF EXISTS "team_user_roles" CASCADE;
DROP TABLE IF EXISTS "team_role_permissions" CASCADE;
DROP TABLE IF EXISTS "team_roles" CASCADE;
DROP TABLE IF EXISTS "departments" CASCADE;
DROP FUNCTION IF EXISTS team_append_only();
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798500000000;
COMMIT;
