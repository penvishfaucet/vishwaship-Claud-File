-- Client CRM (owner 2026-12-29): every customer account can have its own CRM. Its leads, chats, tokens and staff live in
-- their own tables, never in crm_leads (Vishwaship's own sales leads). Rollback: migrations/rollback/0146_client_crm.down.sql
CREATE TABLE IF NOT EXISTS "ccrm_settings" (
  "org_id" text PRIMARY KEY NOT NULL REFERENCES "orgs"("id"),
  "last_lead_no" integer DEFAULT 0 NOT NULL,
  "auto_assign" boolean DEFAULT false NOT NULL,
  "messages" jsonb,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ccrm_members" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id"),
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "role" text DEFAULT 'executive' NOT NULL,
  "gets_leads" boolean DEFAULT true NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ccrm_members_org" ON "ccrm_members" ("org_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ccrm_leads" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "lead_no" integer NOT NULL,
  "name" text NOT NULL,
  "mobile" text,
  "email" text,
  "city" text,
  "company" text,
  "interest" text,
  "source" text DEFAULT 'manual' NOT NULL,
  "campaign" text,
  "ad_name" text,
  "form_name" text,
  "answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "stage" text DEFAULT 'new' NOT NULL,
  "close_reason" text,
  "quality" text DEFAULT 'unrated' NOT NULL,
  "assigned_to" text,
  "assigned_at" timestamp with time zone,
  "call_attempts" integer DEFAULT 0 NOT NULL,
  "last_call_at" timestamp with time zone,
  "last_call_outcome" text,
  "next_follow_up_at" timestamp with time zone,
  "last_note" text,
  "last_wa_in_at" timestamp with time zone,
  "wa_unread" integer DEFAULT 0 NOT NULL,
  "wa_opt_out_at" timestamp with time zone,
  "won_at" timestamp with time zone,
  "won_from" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" text,
  "last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ccrm_leads_org_id" ON "ccrm_leads" ("org_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ccrm_leads_no" ON "ccrm_leads" ("org_id","lead_no");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ccrm_leads_stage" ON "ccrm_leads" ("org_id","stage","assigned_to");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ccrm_leads_mobile" ON "ccrm_leads" ("org_id","mobile");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ccrm_activities" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL,
  "lead_id" text NOT NULL,
  "kind" text NOT NULL,
  "body" text,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  -- an entry can only hang on a lead of the same account
  CONSTRAINT "ccrm_activities_lead" FOREIGN KEY ("org_id","lead_id") REFERENCES "ccrm_leads"("org_id","id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ccrm_activities_lead_at" ON "ccrm_activities" ("lead_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ccrm_activities_org_at" ON "ccrm_activities" ("org_id","kind","created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ccrm_connections" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "kind" text NOT NULL,
  "external_id" text NOT NULL,
  "name" text NOT NULL,
  "secret_enc" text NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "webhook_key" text NOT NULL,
  "last_ok_at" timestamp with time zone,
  "last_event_at" timestamp with time zone,
  "last_error" text,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ccrm_connections_one" ON "ccrm_connections" ("org_id","kind","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ccrm_connections_key" ON "ccrm_connections" ("webhook_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ccrm_connections_ext" ON "ccrm_connections" ("kind","external_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ccrm_meta_leads" (
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "meta_lead_id" text NOT NULL,
  "lead_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("org_id","meta_lead_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ccrm_messages" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "lead_id" text,
  "mobile" text NOT NULL,
  "name" text,
  "direction" text NOT NULL,
  "body" text NOT NULL,
  "wa_msg_id" text,
  "status" text,
  "error" text,
  "by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ccrm_messages_lead" FOREIGN KEY ("org_id","lead_id") REFERENCES "ccrm_leads"("org_id","id")
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ccrm_messages_wa" ON "ccrm_messages" ("org_id","wa_msg_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ccrm_messages_chat" ON "ccrm_messages" ("org_id","mobile","created_at");--> statement-breakpoint
-- ON for two accounts only (owner): Penvish Bath Fitting and Ganga Super Collection. A name must match exactly one account.
INSERT INTO "feature_overrides" ("id", "org_id", "module", "enabled", "updated_by")
SELECT 'fo_cc_' || substr(md5(random()::text || w."org_id"), 1, 20), w."org_id", 'client_crm', true, 'system'
FROM (
  SELECT min("id") AS "org_id" FROM "orgs" WHERE "business_name" ~* '^\s*penvish\s+bath\s+fittings?\s*$' HAVING count(*) = 1
  UNION ALL
  SELECT min("id") FROM "orgs" WHERE "business_name" ~* '^\s*ganga\s+super\s+collections?\s*$' HAVING count(*) = 1
) w
ON CONFLICT ("org_id", "module") DO UPDATE SET "enabled" = true, "updated_at" = now();--> statement-breakpoint
INSERT INTO "audit_log" ("id", "actor_kind", "action", "target_type", "target_id", "details")
SELECT 'aud_cc' || substr(md5(random()::text), 1, 18), 'system', 'features.override', 'module', 'client_crm',
  jsonb_build_object('matches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o."id", 'name', o."business_name")) FROM "orgs" o
    WHERE o."business_name" ~* '(penvish\s+bath|ganga\s+super)'), '[]'::jsonb),
    'reason', 'owner 2026-12-29: own CRM, on for Penvish Bath Fitting and Ganga Super Collection first');
