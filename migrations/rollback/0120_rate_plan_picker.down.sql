-- Undo 0120: plan choice on the Rate Calculator off for every account.
DELETE FROM "feature_overrides" WHERE "module" = 'rate_plan_picker';
