-- Owner 2026-12-24: a second Shipmozo account with better rates, as a partner of its own ("Shipmozo Plus", codes VPLUS01B2C / VPLUS02B2B).
-- The first Shipmozo account, its name, codes, margins and status are not touched. Only missing rows and keys are added.
-- Both services start switched off, without keys. API settings that belong to Shipmozo's API (not to the account) are taken from the first account.
INSERT INTO "provider_accounts" ("id", "adapter", "category", "label", "mode", "status", "config_public")
SELECT 'pa_shipmozo_plus_' || lower(v.svc), 'shipmozo_plus', 'shipping', 'Shipmozo Plus ' || v.svc, 'live', 'disabled',
  jsonb_build_object('service', v.svc, 'brandName', 'Shipmozo Plus', 'logoCode', NULL, 'route', 'aggregator', 'partnerCode', v.code,
    'payments', '{"prepaid": true, "cod": true, "fod": false, "fodStatus": "not_supported"}'::jsonb, 'pilotOrgIds', '[]'::jsonb)
  || coalesce((SELECT jsonb_strip_nulls(jsonb_build_object('typeOfPackage', p."config_public"->'typeOfPackage', 'rovType', p."config_public"->'rovType', 'gstTreatment', p."config_public"->'gstTreatment', 'skipManualPickup', p."config_public"->'skipManualPickup'))
      FROM "provider_accounts" p WHERE p."adapter" = 'shipmozo' AND p."status" <> 'archived' AND p."config_public"->>'service' = v.svc ORDER BY (p."status" = 'enabled') DESC, p."created_at" LIMIT 1), '{}'::jsonb)
FROM (VALUES ('B2C', 'VPLUS01B2C'), ('B2B', 'VPLUS02B2B')) AS v(svc, code)
WHERE NOT EXISTS (SELECT 1 FROM "provider_accounts" x WHERE x."adapter" = 'shipmozo_plus' AND x."config_public"->>'service' = v.svc);--> statement-breakpoint
-- 25% on the default (Gold) price list, editable in Admin → Pricing.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_smplus_' || v.svc || '_' || substr(md5(random()::text), 1, 6), 'shipmozo_plus:' || v.svc, NULL, 2500, 1, now(), 'system:owner-2026-12-24'
FROM (VALUES ('B2C'), ('B2B')) AS v(svc)
WHERE NOT EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" IS NULL AND m."provider" IN ('shipmozo_plus', 'shipmozo_plus:' || v.svc));--> statement-breakpoint
-- Every other list, and accounts with margins of their own, keep their "all other couriers" % for it until the owner sets one.
UPDATE "price_lists" SET "margins" = '{"shipmozo_plus:B2C": 2500, "shipmozo_plus:B2B": 2500}'::jsonb || "margins" WHERE "is_default";
