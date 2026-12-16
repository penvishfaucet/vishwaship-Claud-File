-- Rollback of 0115_crm2_flow (drops only what 0115 added; leads, customers, calls and notes stay).
DROP TABLE IF EXISTS "crm_saves";
DROP TABLE IF EXISTS "crm_work_items";
DROP TABLE IF EXISTS "crm_work_sessions";
DROP INDEX IF EXISTS "crm_leads_life";
DROP INDEX IF EXISTS "crm_leads_org";
ALTER TABLE "sales_reps" DROP COLUMN IF EXISTS "team";
ALTER TABLE "crm_leads" DROP COLUMN IF EXISTS "life", DROP COLUMN IF EXISTS "life_at", DROP COLUMN IF EXISTS "life_hold", DROP COLUMN IF EXISTS "last_call_result", DROP COLUMN IF EXISTS "na_streak",
  DROP COLUMN IF EXISTS "next_action", DROP COLUMN IF EXISTS "next_note", DROP COLUMN IF EXISTS "signup_link_at", DROP COLUMN IF EXISTS "review_at", DROP COLUMN IF EXISTS "intro_state",
  DROP COLUMN IF EXISTS "intro_at", DROP COLUMN IF EXISTS "intro_note", DROP COLUMN IF EXISTS "qual", DROP COLUMN IF EXISTS "first_shipment_at", DROP COLUMN IF EXISTS "last_shipment_at";
