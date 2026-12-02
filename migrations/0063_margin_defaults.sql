-- Owner 2026-12-03: default margin 10% on every provider (Shipmozo B2C/B2B, Delhivery B2C, Delhivery B2B, Shipora X,
-- Shiprocket) and the global default, 15% on Velocity. Each is editable in Admin → Pricing; a client's own % (per
-- provider, Admin → Customers → Pricing) still comes first. New and non-KYC accounts, the website calculator, the
-- franchise rate lists and the rate list emails all use these defaults. Every replaced value is kept in the Audit Log
-- (action pricing.default_replaced / pricing.non_kyc_default_off / franchise_rate_list.default_margin).
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_mg' || substr(md5(random()::text || r."id"), 1, 18), 'system', 'pricing.default_replaced', 'markup_rule', r."id",
  jsonb_build_object('provider', r."provider", 'oldBps', r."bps", 'oldVersion', r."version", 'newBps', CASE WHEN r."provider" LIKE 'velocity%' THEN 1500 ELSE 1000 END)
FROM "markup_rules" r
WHERE r."org_id" IS NULL AND r."cleared_at" IS NULL AND r."provider" IN (
  '*', 'shipmozo', 'shipmozo:B2C', 'shipmozo:B2B', 'velocity', 'velocity:B2C', 'delhivery_b2c', 'delhivery_b2b', 'delhivery_b2c:B2C', 'delhivery_b2b:B2B',
  'shiporax', 'shiporax:B2C', 'shiporax:B2B', 'shiprocket', 'shiprocket:B2C');--> statement-breakpoint
UPDATE "markup_rules" SET "cleared_at" = now()
WHERE "org_id" IS NULL AND "cleared_at" IS NULL AND "provider" IN (
  '*', 'shipmozo', 'shipmozo:B2C', 'shipmozo:B2B', 'velocity', 'velocity:B2C', 'delhivery_b2c', 'delhivery_b2b', 'delhivery_b2c:B2C', 'delhivery_b2b:B2B',
  'shiporax', 'shiporax:B2C', 'shiporax:B2B', 'shiprocket', 'shiprocket:B2C');--> statement-breakpoint
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_' || replace(replace(k.provider, ':', '_'), '*', 'all') || '_' || substr(md5(random()::text), 1, 6), k.provider, NULL, k.bps,
  coalesce((SELECT max(m."version") FROM "markup_rules" m WHERE m."provider" = k.provider AND m."org_id" IS NULL), 0) + 1, now(), 'system:owner-2026-12-03'
FROM (VALUES ('*', 1000), ('shipmozo:B2C', 1000), ('shipmozo:B2B', 1000), ('velocity:B2C', 1500), ('delhivery_b2c', 1000), ('delhivery_b2b', 1000),
  ('shiporax:B2C', 1000), ('shiprocket:B2C', 1000)) AS k(provider, bps);--> statement-breakpoint
-- Non-KYC accounts: the separate non-KYC margin is switched off (its % is kept, Admin can switch it on again).
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_nk' || substr(md5(random()::text), 1, 18), 'system', 'pricing.non_kyc_default_off', 'setting', 'non_kyc_markup',
  jsonb_build_object('old', coalesce((SELECT "value" FROM "pricing_settings" WHERE "key" = 'non_kyc_markup'), '{"enabled": true, "bps": 3000, "builtIn": true}'::jsonb));--> statement-breakpoint
INSERT INTO "pricing_settings" ("key", "value") VALUES ('non_kyc_markup', '{"enabled": false, "bps": 3000}'::jsonb)
ON CONFLICT ("key") DO UPDATE SET "value" = jsonb_set("pricing_settings"."value", '{enabled}', 'false'::jsonb), "version" = "pricing_settings"."version" + 1, "updated_at" = now();--> statement-breakpoint
-- Franchise Rate List page: no fixed margin — each provider's default margin (personal links keep their own %).
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_fr' || substr(md5(random()::text), 1, 18), 'system', 'franchise_rate_list.default_margin', 'setting', 'franchise_rate_list',
  jsonb_build_object('oldMarginBps', "value"->'marginBps', 'new', 'provider defaults')
FROM "pricing_settings" WHERE "key" = 'franchise_rate_list';--> statement-breakpoint
UPDATE "pricing_settings" SET "value" = jsonb_set("value", '{marginBps}', 'null'::jsonb), "version" = "version" + 1, "updated_at" = now()
WHERE "key" = 'franchise_rate_list';
