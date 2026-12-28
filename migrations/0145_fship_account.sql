-- Owner 2026-12-29: Fship (aggregator, B2C) as a courier partner of its own, code F001B2C. Gold 20%, Gold Plus 15%, Smart Saver 13%.
-- Only missing rows and keys are added. The account starts switched off, without a key: no rate shows until Admin saves the key and activates it.
INSERT INTO "provider_accounts" ("id", "adapter", "category", "label", "mode", "status", "config_public")
SELECT 'pa_fship_b2c', 'fship', 'shipping', 'Fship B2C', 'live', 'disabled',
  '{"service": "B2C", "brandName": "Fship", "logoCode": null, "route": "aggregator", "partnerCode": "F001B2C", "payments": {"prepaid": true, "cod": true, "fod": false, "fodStatus": "not_supported"}, "pilotOrgIds": []}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM "provider_accounts" WHERE "adapter" = 'fship');--> statement-breakpoint
-- Default (Gold) margin, editable in Admin → Pricing.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_fship_B2C_' || substr(md5(random()::text), 1, 6), 'fship:B2C', NULL, 2000, 1, now(), 'system:owner-2026-12-29'
WHERE NOT EXISTS (SELECT 1 FROM "markup_rules" WHERE "org_id" IS NULL AND "provider" IN ('fship', 'fship:B2C'));--> statement-breakpoint
-- Price lists: without a key of its own Fship would take the list's "all other couriers" %. Any list the owner did not name gets the Gold 20%.
UPDATE "price_lists" SET "margins" = "margins" || jsonb_build_object('fship', CASE
    WHEN "is_default" THEN 2000
    WHEN "name" ~* 'gold\s*plus' THEN 1500
    WHEN "name" ~* 'smart\s*saver' THEN 1300
    ELSE 2000 END)
WHERE NOT ("margins" ? 'fship');--> statement-breakpoint
-- Accounts that hold a copy of a price list get the same % as their list, so they stay on it. Accounts with margins set by hand are not touched.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_fship_' || substr(md5(random()::text || s."org_id"), 1, 18), 'fship', s."org_id", (l."margins"->>'fship')::int, 1, now(), 'price_list:' || l."id"
FROM "org_settings" s JOIN "price_lists" l ON l."id" = s."value"->>'id' AND NOT l."is_default"
WHERE s."key" = 'price_list'
  AND EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" = 'velocity' AND m."cleared_at" IS NULL)
  AND NOT EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" IN ('fship', 'fship:B2C'));
