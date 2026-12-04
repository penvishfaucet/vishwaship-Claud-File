-- Owner 2026-12-04: AI support agent. Complaints / escalations to courier partners go out from the owner's own
-- mailbox (Gmail / SMTP, password stored encrypted), to the escalation addresses set per partner and courier.
-- Every outbound message (partner mail, follow-up, customer reply) is kept here, drafts included, as the audit log.
CREATE TABLE IF NOT EXISTS "support_mailboxes" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"kind" text NOT NULL,
	"smtp_host" text,
	"smtp_port" integer,
	"imap_host" text,
	"imap_port" integer,
	"username" text,
	"secrets_enc" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_test_at" timestamp with time zone,
	"last_test_ok" boolean,
	"last_test_message" text,
	"imap_last_uid" integer DEFAULT 0 NOT NULL,
	"imap_uid_validity" text,
	"imap_checked_at" timestamp with time zone,
	"imap_error" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_mailboxes_email" ON "support_mailboxes" USING btree ("email");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "escalation_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"carrier_code" text DEFAULT '*' NOT NULL,
	"to_emails" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cc_emails" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "escalation_contacts_key" ON "escalation_contacts" USING btree ("provider","carrier_code");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "partner_escalations" (
	"id" text PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"shipment_id" text,
	"awb" text NOT NULL,
	"provider" text NOT NULL,
	"carrier_code" text,
	"ticket_id" text,
	"issue_type" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"mailbox_id" text,
	"subject" text NOT NULL,
	"follow_ups" integer DEFAULT 0 NOT NULL,
	"next_follow_up_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"last_reply_at" timestamp with time zone,
	"reply_summary" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_escalations_ref" ON "partner_escalations" USING btree ("ref");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_escalations_shipment" ON "partner_escalations" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_escalations_status" ON "partner_escalations" USING btree ("status","next_follow_up_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_agent_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"direction" text DEFAULT 'out' NOT NULL,
	"escalation_id" text,
	"ticket_id" text,
	"mailbox_id" text,
	"from_email" text,
	"to_emails" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cc_emails" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"language" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"ai_generated" boolean DEFAULT false NOT NULL,
	"ai_note" text,
	"error" text,
	"message_id" text,
	"in_reply_to" text,
	"dedupe_key" text,
	"created_by" text,
	"approved_by" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "support_agent_messages_dedupe" ON "support_agent_messages" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_agent_messages_status" ON "support_agent_messages" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_agent_messages_escalation" ON "support_agent_messages" USING btree ("escalation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_agent_messages_ticket" ON "support_agent_messages" USING btree ("ticket_id");
