-- Rollback of 0098_velocity_net_18.sql. Run by hand, after a backup. Never run automatically.
-- Also restore PROVIDER_BASE_UPLIFT_BPS.velocity = 1000 and BUILT_IN_PROVIDER_BPS.velocity = 1500 in
-- src/server/pricing/engine.ts. Puts Velocity's provider default back to 15%.
UPDATE "markup_rules" SET "cleared_at" = now()
WHERE "org_id" IS NULL AND "cleared_at" IS NULL AND "provider" = 'velocity:B2C' AND "created_by" = 'system:owner-2026-12-11';
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_velocity_B2C_' || substr(md5(random()::text), 1, 6), 'velocity:B2C', NULL, 1500,
  coalesce((SELECT max(m."version") FROM "markup_rules" m WHERE m."provider" = 'velocity:B2C' AND m."org_id" IS NULL), 0) + 1, now(), 'system:rollback-0098';
