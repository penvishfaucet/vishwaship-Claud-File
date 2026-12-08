-- Rollback for 0083_team_hiring.sql. NEVER run automatically. Run by hand, on a database backup first, only after
-- rolling back any later migration (0084 before 0083). All portal data in these tables is lost.
BEGIN;
DROP TABLE IF EXISTS "team_counters" CASCADE;
DROP TABLE IF EXISTS "onboarding_checklists" CASCADE;
DROP TABLE IF EXISTS "employee_bank_details" CASCADE;
DROP TABLE IF EXISTS "employee_compensation" CASCADE;
DROP TABLE IF EXISTS "employees" CASCADE;
DROP TABLE IF EXISTS "policy_acceptances" CASCADE;
DROP TABLE IF EXISTS "kyc_submissions" CASCADE;
DROP TABLE IF EXISTS "kyc_requirements" CASCADE;
DROP TABLE IF EXISTS "signature_events" CASCADE;
DROP TABLE IF EXISTS "signatures" CASCADE;
DROP TABLE IF EXISTS "offer_links" CASCADE;
DROP TABLE IF EXISTS "offers" CASCADE;
DROP TABLE IF EXISTS "perk_catalogue" CASCADE;
DROP TABLE IF EXISTS "hiring_decisions" CASCADE;
DROP TABLE IF EXISTS "scorecards" CASCADE;
DROP TABLE IF EXISTS "scorecard_templates" CASCADE;
DROP TABLE IF EXISTS "interview_panel" CASCADE;
DROP TABLE IF EXISTS "interviews" CASCADE;
DROP TABLE IF EXISTS "application_events" CASCADE;
DROP TABLE IF EXISTS "application_notes" CASCADE;
DROP TABLE IF EXISTS "applications" CASCADE;
DROP TABLE IF EXISTS "candidates" CASCADE;
DROP TABLE IF EXISTS "vacancies" CASCADE;
DROP TABLE IF EXISTS "requisitions" CASCADE;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1798510000000;
COMMIT;
