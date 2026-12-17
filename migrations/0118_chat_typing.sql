-- "Typing…" for the customer (owner 2026-12-17): until when our side is preparing a reply on this ticket / chat.
-- One optional column, nothing else changes. Rollback: rollback/0118_chat_typing.down.sql
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "typing_until" timestamp with time zone;
