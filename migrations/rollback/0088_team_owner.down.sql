-- Rollback for 0088_team_owner.sql. Run by hand only, after taking a backup.
-- Removes only what 0088 added. The export log and the record of data removals are lost; nothing else is touched.
-- Personal data already removed under the keeping-period rule cannot be brought back by this file (only from a backup).
BEGIN;
DROP TABLE IF EXISTS "retention_runs";
DROP TABLE IF EXISTS "export_log";
DROP INDEX IF EXISTS "applications_status_updated_idx";
DROP INDEX IF EXISTS "expense_claims_status_idx";
DROP INDEX IF EXISTS "employees_status_idx";
ALTER TABLE "candidates" DROP COLUMN IF EXISTS "removed_at";
DELETE FROM "team_role_permissions" WHERE "resource" IN ('owner_dashboard','data');
DELETE FROM "pricing_settings" WHERE "key" IN ('team_permission_defaults_v4','team_data');
COMMIT;
