-- Rollback of 0100_velocity_restore_15.sql. Run by hand, after a backup. Never run automatically.
-- Puts Velocity's default back to 18% (0098). Also set PROVIDER_BASE_UPLIFT_BPS.velocity to 0 and
-- BUILT_IN_PROVIDER_BPS.velocity to 1800 in src/server/pricing/engine.ts, as in commit 79e609e.
UPDATE "markup_rules" SET "cleared_at" = now()
WHERE "org_id" IS NULL AND "cleared_at" IS NULL AND "provider" = 'velocity:B2C' AND "created_by" = 'system:owner-2026-12-11-restore';
INSERT INTO "markup_rules" ("id", "provider", "org_id", "bps", "version", "effective_from", "created_by")
SELECT 'mk_dflt_velocity_B2C_' || substr(md5(random()::text), 1, 6), 'velocity:B2C', NULL, 1800,
  coalesce((SELECT max(m."version") FROM "markup_rules" m WHERE m."provider" = 'velocity:B2C' AND m."org_id" IS NULL), 0) + 1, now(), 'system:rollback-0100';
