-- Owner 2026-12-11: the most-profitable-partner pick (src/lib/partner-pick.ts) starts ON for ONE account only,
-- "Maa Sharda Trading Company" (also written "Ma Sharda" / "Maa Shaarda"); all accounts and the public calculator OFF.
-- Only when exactly one account matches is it switched on; otherwise the list stays empty and the candidates are
-- written to the Audit Log, for Admin → Pricing → "Most profitable partner".
-- Rollback: migrations/rollback/0101_partner_pick_one_account.down.sql
INSERT INTO "pricing_settings" ("key", "value")
SELECT 'partner_pick', jsonb_build_object('all', false, 'orgIds',
  CASE WHEN count(*) = 1 THEN jsonb_agg(o."id") ELSE '[]'::jsonb END)
FROM "orgs" o WHERE o."business_name" ~* '^\s*maa?\s*sha+rda'
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "version" = "pricing_settings"."version" + 1, "updated_at" = now();
--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_pp' || substr(md5(random()::text), 1, 18), 'system', 'pricing.partner_pick', 'setting', 'partner_pick',
  jsonb_build_object('after', (SELECT s."value" FROM "pricing_settings" s WHERE s."key" = 'partner_pick'),
    'matches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o."id", 'name', o."business_name")) FROM "orgs" o WHERE o."business_name" ~* '^\s*maa?\s*sha+rda'), '[]'::jsonb),
    'reason', 'owner 2026-12-11: most profitable partner for Maa Sharda only (on only when exactly one account matches)');
