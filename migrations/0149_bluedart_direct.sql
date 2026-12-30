-- Owner 2026-12-30: Blue Dart Direct on the owner's own Blue Dart account, B2C (VIBD001B2C) and B2B (VIBD002B2B).
-- Only missing rows and keys are added. Both services start switched off, without keys; nothing can be quoted or booked until Admin saves
-- the keys, confirms the product codes and activates them. Surcharges: bluedart.com, December 2026 (they stop by themselves after the month).
-- Rollback: rollback/0149_bluedart_direct.sql
INSERT INTO "provider_accounts" ("id", "adapter", "category", "label", "mode", "status", "config_public")
SELECT 'pa_bluedart_' || lower(v.svc), 'bluedart', 'shipping', 'Blue Dart Direct ' || v.svc, 'live', 'disabled',
  jsonb_build_object('service', v.svc, 'brandName', 'Blue Dart Direct', 'logoCode', 'blue-dart', 'route', 'direct', 'partnerCode', NULL,
    'payments', jsonb_build_object('prepaid', true, 'cod', v.svc = 'B2C', 'fod', false, 'fodStatus', 'not_supported'), 'pilotOrgIds', '[]'::jsonb,
    'bdMonth', '2026-12', 'bdFuelAir', 103.8, 'bdFuelSurface', 103.8, 'bdCaf', 20)
FROM (VALUES ('B2C'), ('B2B')) AS v(svc)
WHERE NOT EXISTS (SELECT 1 FROM "provider_accounts" x WHERE x."adapter" = 'bluedart' AND x."status" <> 'archived' AND x."config_public"->>'service' = v.svc)
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
-- 20% default margin like the other direct couriers, editable in Admin → Pricing.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_bluedart_' || v.svc || '_' || substr(md5(random()::text), 1, 6), 'bluedart:' || v.svc, NULL, 2000, 1, now(), 'system:owner-2026-12-30'
FROM (VALUES ('B2C'), ('B2B')) AS v(svc)
WHERE NOT EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" IS NULL AND m."provider" IN ('bluedart', 'bluedart:' || v.svc));--> statement-breakpoint
-- Price lists: without a key of its own Blue Dart would take the list's "all other couriers" %.
UPDATE "price_lists" SET "margins" = '{"bluedart:B2C": 2000, "bluedart:B2B": 2000}'::jsonb || "margins";--> statement-breakpoint
-- Accounts that hold a copy of a price list get the same %, so they stay on their list. Accounts with margins set by hand are not touched.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_bluedart_' || substr(md5(random()::text || s."org_id" || v.svc), 1, 18), 'bluedart:' || v.svc, s."org_id", (l."margins"->>('bluedart:' || v.svc))::int, 1, now(), 'price_list:' || l."id"
FROM "org_settings" s JOIN "price_lists" l ON l."id" = s."value"->>'id' AND NOT l."is_default" CROSS JOIN (VALUES ('B2C'), ('B2B')) AS v(svc)
WHERE s."key" = 'price_list'
  AND EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" = 'velocity' AND m."cleared_at" IS NULL)
  AND NOT EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" IN ('bluedart', 'bluedart:' || v.svc));
