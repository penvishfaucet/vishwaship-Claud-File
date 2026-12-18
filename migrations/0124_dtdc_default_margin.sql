-- Owner 2026-12-18: DTDC Direct starts at a 20% default margin, editable in Admin → Pricing. DTDC is a new partner key, so
-- nothing existing is changed: only rows and keys that do not exist yet are added.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_dtdc_B2C_' || substr(md5(random()::text), 1, 6), 'dtdc:B2C', NULL, 2000, 1, now(), 'system:owner-2026-12-18'
WHERE NOT EXISTS (SELECT 1 FROM "markup_rules" WHERE "org_id" IS NULL AND "provider" IN ('dtdc', 'dtdc:B2C'));--> statement-breakpoint
-- Price lists: without a key of its own DTDC would take the list's "all other couriers" %.
UPDATE "price_lists" SET "margins" = "margins" || '{"dtdc": 2000}'::jsonb WHERE NOT ("margins" ? 'dtdc');--> statement-breakpoint
-- Accounts that hold a copy of a price list (a margin per courier partner) get the same DTDC 20%, so they stay on their
-- list. Accounts on no list (one agreed % for every courier, or margins set by hand) are not touched.
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dtdc_' || substr(md5(random()::text || s."org_id"), 1, 18), 'dtdc', s."org_id", 2000, 1, now(), 'price_list:' || (s."value"->>'id')
FROM "org_settings" s
WHERE s."key" = 'price_list' AND s."value"->>'id' IN (SELECT "id" FROM "price_lists" WHERE NOT "is_default")
  AND EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" = 'velocity' AND m."cleared_at" IS NULL)
  AND NOT EXISTS (SELECT 1 FROM "markup_rules" m WHERE m."org_id" = s."org_id" AND m."provider" IN ('dtdc', 'dtdc:B2C'));
