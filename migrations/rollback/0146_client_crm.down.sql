DELETE FROM "feature_overrides" WHERE "module" = 'client_crm';
DROP TABLE IF EXISTS "ccrm_messages", "ccrm_meta_leads", "ccrm_connections", "ccrm_activities", "ccrm_leads", "ccrm_members", "ccrm_settings";
