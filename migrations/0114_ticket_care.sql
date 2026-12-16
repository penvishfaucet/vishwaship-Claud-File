-- Every ticket is carried to closed (owner 2026-12-16): who the ticket waits for, why it is not closed yet, the next step.
-- Additive only. Rollback: rollback/0114_ticket_care.down.sql
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "care" jsonb;
