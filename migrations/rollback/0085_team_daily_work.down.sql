-- Rollback for 0085_team_daily_work.sql. NEVER run automatically. Run by hand, on a database backup first, and before
-- rolling back 0084 or 0083. All Phase 2 data in these tables is lost.
BEGIN;
UPDATE "automation_rules" SET "enabled" = false, "action_type" = 'later_phase', "trigger_config" = '{"source":"later_phase","phase":2}'::jsonb
	WHERE "key" IN ('recurring_daily_tasks', 'overdue_task_escalation', 'manager_daily_digest');
DELETE FROM "team_role_permissions" WHERE "resource" IN ('task', 'call', 'attendance', 'leave', 'announcement', 'request', 'payslip', 'staffing', 'team');
DELETE FROM "pricing_settings" WHERE "key" IN ('team_permission_defaults_v2', 'team_work');
DELETE FROM "approvals" WHERE "record_type" IN ('leave_request', 'staffing_request');
DROP TABLE IF EXISTS "team_digests" CASCADE;
DROP TABLE IF EXISTS "staffing_requests" CASCADE;
DROP TABLE IF EXISTS "payslips" CASCADE;
DROP TABLE IF EXISTS "employee_policy_acks" CASCADE;
DROP TABLE IF EXISTS "employee_requests" CASCADE;
DROP TABLE IF EXISTS "announcements" CASCADE;
DROP TABLE IF EXISTS "leave_requests" CASCADE;
DROP TABLE IF EXISTS "leave_balances" CASCADE;
DROP TABLE IF EXISTS "leave_types" CASCADE;
DROP TABLE IF EXISTS "attendance_days" CASCADE;
DROP TABLE IF EXISTS "calls" CASCADE;
DROP TABLE IF EXISTS "task_attachments" CASCADE;
DROP TABLE IF EXISTS "task_comments" CASCADE;
DROP TABLE IF EXISTS "task_checklist_items" CASCADE;
DROP TABLE IF EXISTS "tasks" CASCADE;
DROP TABLE IF EXISTS "task_templates" CASCADE;
COMMIT;
-- The three event rules added in Phase 2 stay as rows (their run history is kept) but are switched off. Run after the
-- statements above if they were not included in the same session:
UPDATE "automation_rules" SET "enabled" = false WHERE "key" IN ('onboarding_first_week', 'leave_decision_notice', 'staffing_decision_notice');
