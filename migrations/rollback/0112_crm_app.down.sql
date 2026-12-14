-- Rollback of 0112_crm_app (drops only what 0112 added).
DROP TABLE IF EXISTS "crm_status_log";
DROP TABLE IF EXISTS "crm_notifications";
DROP TABLE IF EXISTS "crm_remarks";
DROP TABLE IF EXISTS "crm_commitments";
DROP TABLE IF EXISTS "crm_bulk_jobs";
ALTER TABLE "staff_presence" DROP COLUMN IF EXISTS "work_status", DROP COLUMN IF EXISTS "work_status_at", DROP COLUMN IF EXISTS "work_status_note", DROP COLUMN IF EXISTS "current_lead_id", DROP COLUMN IF EXISTS "current_lead_at", DROP COLUMN IF EXISTS "app_seen_at", DROP COLUMN IF EXISTS "last_logout_at";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "demo_status", DROP COLUMN IF EXISTS "demo_features", DROP COLUMN IF EXISTS "fu_first_due_at", DROP COLUMN IF EXISTS "fu_reschedules";
ALTER TABLE "crm_activities" DROP COLUMN IF EXISTS "source";
DROP INDEX IF EXISTS "crm_activities_by"; DROP INDEX IF EXISTS "crm_activities_kind_at";
ALTER TABLE "crm_events" DROP COLUMN IF EXISTS "platform", DROP COLUMN IF EXISTS "purpose", DROP COLUMN IF EXISTS "link", DROP COLUMN IF EXISTS "actual_start_at", DROP COLUMN IF EXISTS "actual_end_at", DROP COLUMN IF EXISTS "verified_by", DROP COLUMN IF EXISTS "feedback", DROP COLUMN IF EXISTS "demo_features";
