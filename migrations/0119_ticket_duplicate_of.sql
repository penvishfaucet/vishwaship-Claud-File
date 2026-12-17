-- One running ticket per complaint (owner 2026-12-17): the running ticket that this one repeats.
-- One optional column, nothing else changes. Rollback: rollback/0119_ticket_duplicate_of.down.sql
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "duplicate_of" text;
