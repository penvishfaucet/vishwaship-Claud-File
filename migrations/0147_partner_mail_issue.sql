-- One mail per courier partner per day (owner 2026-12-29): what each mail to a partner is about, so that issues that wait can be grouped.
-- Additive only. Rollback: rollback/0147_partner_mail_issue.sql
ALTER TABLE "support_agent_messages" ADD COLUMN IF NOT EXISTS "issue_type" text;
