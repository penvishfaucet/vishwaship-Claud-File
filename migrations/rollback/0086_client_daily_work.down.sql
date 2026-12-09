-- Rollback of 0086_client_daily_work.sql. Run by hand only, after a backup. Removes Phase 3 data (ticket routing
-- fields, client checklists, reminder log, the clients' daily-work settings). Existing ticket data is not touched.
BEGIN;
DROP TABLE IF EXISTS "client_reminders";
DROP TABLE IF EXISTS "client_checklists";
DROP INDEX IF EXISTS "tickets_team_sla";
ALTER TABLE "tickets" DROP COLUMN IF EXISTS "assigned_to";
ALTER TABLE "tickets" DROP COLUMN IF EXISTS "first_response_at";
ALTER TABLE "tickets" DROP COLUMN IF EXISTS "sla_due_at";
ALTER TABLE "tickets" DROP COLUMN IF EXISTS "priority";
ALTER TABLE "tickets" DROP COLUMN IF EXISTS "team";
DELETE FROM "org_settings" WHERE "key" = 'daily_work';
DELETE FROM "pricing_settings" WHERE "key" = 'client_daily_work';
COMMIT;
