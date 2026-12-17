-- Rate Calculator: choose a price list (Gold, Gold Plus, Enterprise, …) and see its rates (owner 2026-12-17).
-- Switch only, ON for one account: Penvish Bath Fitting (the owner's own). The name must match exactly one account.
-- Rollback: rollback/0120_rate_plan_picker.down.sql
INSERT INTO "feature_overrides" ("id", "org_id", "module", "enabled", "updated_by")
SELECT 'fo_rpp_' || substr(md5(random()::text), 1, 20), min("id"), 'rate_plan_picker', true, 'system'
FROM "orgs" WHERE "business_name" ~* '^\s*penvish\s+bath\s+fittings?\s*$'
HAVING count(*) = 1
ON CONFLICT ("org_id", "module") DO UPDATE SET "enabled" = true, "updated_at" = now();
--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_rpp' || substr(md5(random()::text), 1, 18), 'system', 'features.override', 'module', 'rate_plan_picker',
  jsonb_build_object('matches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o."id", 'name', o."business_name")) FROM "orgs" o
    WHERE o."business_name" ~* 'penvish\s+bath'), '[]'::jsonb),
    'reason', 'owner 2026-12-17: plan choice on the Rate Calculator for Penvish Bath Fitting only');
