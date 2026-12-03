-- Owner 2026-12-03: customer plans (Bronze / Silver / Gold, src/server/plans.ts). Accounts already KYC-approved keep
-- their current prices ("standard": the provider defaults, no trial or recharge condition) until Admin gives them a
-- plan; every other account — and every new sign-up — is on Bronze. Plan margins are saved in pricing_settings
-- "customer_plans" (Admin → Pricing → Customer plans); the code holds the starting values.
INSERT INTO "org_settings" ("org_id", "key", "value", "updated_by")
SELECT o."id", 'plan', jsonb_build_object('plan', 'standard', 'since', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'by', 'system:plans-launch'), 'system:plans-launch'
FROM "orgs" o WHERE o."kyc_status" = 'approved'
ON CONFLICT ("org_id", "key") DO NOTHING;
