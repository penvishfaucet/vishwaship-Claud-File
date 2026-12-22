-- GST billing, accounting and reconciliation (2026-12-22). Adds tables only; existing amounts, invoices and wallets are not changed.
-- Rollback: rollback/0129_gst_finance.down.sql
ALTER TYPE "public"."staff_role" ADD VALUE IF NOT EXISTS 'ca';--> statement-breakpoint
CREATE TABLE "doc_sequences" ("series" text PRIMARY KEY NOT NULL, "last" integer DEFAULT 0 NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE TABLE "gst_service_configs" (
 "id" text PRIMARY KEY NOT NULL, "service" text NOT NULL, "name" text NOT NULL, "category" text NOT NULL, "sac" text NOT NULL, "rate_bps" integer NOT NULL,
 "price_basis" text DEFAULT 'exclusive' NOT NULL, "taxability" text DEFAULT 'taxable' NOT NULL, "pos_rule" text DEFAULT 'recipient' NOT NULL, "mechanism" text DEFAULT 'forward' NOT NULL,
 "effective_from" text NOT NULL, "effective_to" text, "notification_ref" text, "ca_status" text DEFAULT 'pending' NOT NULL, "ca_by" text, "ca_at" timestamp with time zone, "note" text,
 "created_by" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "gst_service_configs_from" ON "gst_service_configs" ("service","effective_from");--> statement-breakpoint
CREATE TABLE "org_gst_registrations" (
 "id" text PRIMARY KEY NOT NULL, "org_id" text NOT NULL REFERENCES "orgs"("id"), "gstin" text NOT NULL, "legal_name" text NOT NULL, "trade_name" text, "address" jsonb DEFAULT '{}'::jsonb NOT NULL,
 "billing_email" text, "contact_name" text, "contact_phone" text, "business_status" text, "is_default" boolean DEFAULT false NOT NULL, "status" text DEFAULT 'unverified' NOT NULL, "verified_by" text, "verified_at" timestamp with time zone, "verify_note" text,
 "active" boolean DEFAULT true NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "org_gst_registrations_gstin" ON "org_gst_registrations" ("org_id","gstin");--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "source" text DEFAULT 'system' NOT NULL, ADD COLUMN "file_key" text, ADD COLUMN "file_sha256" text, ADD COLUMN "published_at" timestamp with time zone, ADD COLUMN "issuer" jsonb, ADD COLUMN "settlement" jsonb,
 ADD COLUMN "irn" text, ADD COLUMN "irn_ack_no" text, ADD COLUMN "irn_ack_at" timestamp with time zone, ADD COLUMN "irn_qr" text;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_documents_irn" ON "billing_documents" ("irn") WHERE "irn" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "billing_documents_date" ON "billing_documents" ("doc_date");--> statement-breakpoint
CREATE OR REPLACE FUNCTION billing_documents_immutable() RETURNS trigger AS $$
DECLARE free text[] := ARRAY['irn','irn_ack_no','irn_ack_at','irn_qr','published_at'];
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Issued GST document % cannot be deleted; issue a credit or debit note', OLD.number; END IF;
 IF (to_jsonb(NEW) - free) IS DISTINCT FROM (to_jsonb(OLD) - free) THEN RAISE EXCEPTION 'Issued GST document % cannot be changed; issue a credit or debit note', OLD.number; END IF;
 IF OLD.irn IS NOT NULL AND NEW.irn IS DISTINCT FROM OLD.irn THEN RAISE EXCEPTION 'The IRN of % is already recorded', OLD.number; END IF;
 RETURN NEW;
END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "billing_documents_no_change" BEFORE UPDATE OR DELETE ON "billing_documents" FOR EACH ROW EXECUTE FUNCTION billing_documents_immutable();--> statement-breakpoint
CREATE TABLE "invoice_drafts" (
 "id" text PRIMARY KEY NOT NULL, "org_id" text NOT NULL REFERENCES "orgs"("id"), "period_from" timestamp with time zone NOT NULL, "period_to" timestamp with time zone NOT NULL, "status" text DEFAULT 'draft' NOT NULL,
 "taxable_paise" bigint NOT NULL, "gst_paise" bigint NOT NULL, "lines" integer NOT NULL, "lines_hash" text NOT NULL, "note" text, "doc_id" text, "created_by" text, "approved_by" text, "approved_at" timestamp with time zone, "created_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE INDEX "invoice_drafts_org" ON "invoice_drafts" ("org_id","status");--> statement-breakpoint
CREATE TABLE "acc_journals" (
 "id" text PRIMARY KEY NOT NULL, "entry_date" timestamp with time zone NOT NULL, "period" text NOT NULL, "source_type" text NOT NULL, "source_id" text NOT NULL, "seq" integer DEFAULT 1 NOT NULL,
 "memo" text NOT NULL, "org_id" text, "created_by" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "acc_journals_source" ON "acc_journals" ("source_type","source_id","seq");--> statement-breakpoint
CREATE INDEX "acc_journals_date" ON "acc_journals" ("entry_date");--> statement-breakpoint
CREATE TABLE "acc_lines" (
 "id" text PRIMARY KEY NOT NULL, "journal_id" text NOT NULL REFERENCES "acc_journals"("id"), "account" text NOT NULL, "party" text, "debit_paise" bigint DEFAULT 0 NOT NULL, "credit_paise" bigint DEFAULT 0 NOT NULL,
 CONSTRAINT "acc_lines_one_side" CHECK ("debit_paise" >= 0 AND "credit_paise" >= 0 AND ("debit_paise" = 0) <> ("credit_paise" = 0)));--> statement-breakpoint
CREATE INDEX "acc_lines_journal" ON "acc_lines" ("journal_id");--> statement-breakpoint
CREATE INDEX "acc_lines_account" ON "acc_lines" ("account","party");--> statement-breakpoint
CREATE OR REPLACE FUNCTION acc_append_only() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Accounting entries are never changed or deleted; post an adjustment'; END $$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "acc_journals_append" BEFORE UPDATE OR DELETE ON "acc_journals" FOR EACH ROW EXECUTE FUNCTION acc_append_only();--> statement-breakpoint
CREATE TRIGGER "acc_lines_append" BEFORE UPDATE OR DELETE ON "acc_lines" FOR EACH ROW EXECUTE FUNCTION acc_append_only();--> statement-breakpoint
CREATE TABLE "fin_periods" (
 "period" text PRIMARY KEY NOT NULL, "status" text DEFAULT 'open' NOT NULL, "checks" jsonb DEFAULT '[]'::jsonb NOT NULL, "checked_at" timestamp with time zone, "reviewed_by" text, "reviewed_at" timestamp with time zone,
 "approved_by" text, "approved_at" timestamp with time zone, "locked_by" text, "locked_at" timestamp with time zone, "note" text);--> statement-breakpoint
CREATE TABLE "gst_filings" (
 "id" text PRIMARY KEY NOT NULL, "return_type" text NOT NULL, "period" text NOT NULL, "status" text DEFAULT 'draft' NOT NULL, "figures" jsonb, "arn" text, "filed_on" text, "evidence_key" text,
 "history" jsonb DEFAULT '[]'::jsonb NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "gst_filings_period" ON "gst_filings" ("return_type","period");--> statement-breakpoint
CREATE TABLE "ca_approvals" (
 "id" text PRIMARY KEY NOT NULL, "topic" text NOT NULL, "decision" text NOT NULL, "choice" text, "ca_name" text NOT NULL, "ca_membership" text, "reference" text NOT NULL, "note" text, "evidence_key" text,
 "recorded_by" text NOT NULL, "recorded_role" text NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE INDEX "ca_approvals_topic" ON "ca_approvals" ("topic","created_at");--> statement-breakpoint
CREATE TRIGGER "ca_approvals_append" BEFORE UPDATE OR DELETE ON "ca_approvals" FOR EACH ROW EXECUTE FUNCTION acc_append_only();--> statement-breakpoint
CREATE TABLE "fin_imports" ("id" text PRIMARY KEY NOT NULL, "kind" text NOT NULL, "name" text NOT NULL, "sha256" text NOT NULL, "rows" integer NOT NULL, "added" integer NOT NULL, "period" text, "file_key" text, "created_by" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "fin_imports_file" ON "fin_imports" ("kind","sha256");--> statement-breakpoint
CREATE TABLE "gstr2b_lines" (
 "id" text PRIMARY KEY NOT NULL, "import_id" text NOT NULL REFERENCES "fin_imports"("id"), "period" text NOT NULL, "supplier_gstin" text NOT NULL, "supplier_name" text, "kind" text DEFAULT 'invoice' NOT NULL, "number" text NOT NULL, "doc_date" text,
 "taxable_paise" bigint NOT NULL, "cgst_paise" bigint DEFAULT 0 NOT NULL, "sgst_paise" bigint DEFAULT 0 NOT NULL, "igst_paise" bigint DEFAULT 0 NOT NULL, "itc_available" boolean, "status" text DEFAULT 'missing_in_books' NOT NULL, "bill_id" text, "note" text);--> statement-breakpoint
CREATE UNIQUE INDEX "gstr2b_lines_doc" ON "gstr2b_lines" ("period","supplier_gstin","kind","number");--> statement-breakpoint
CREATE TABLE "bank_lines" (
 "id" text PRIMARY KEY NOT NULL, "import_id" text NOT NULL REFERENCES "fin_imports"("id"), "account" text NOT NULL, "txn_date" timestamp with time zone NOT NULL, "narration" text NOT NULL, "reference" text, "amount_paise" bigint NOT NULL, "balance_paise" bigint,
 "row_hash" text NOT NULL UNIQUE, "status" text DEFAULT 'unmatched' NOT NULL, "match_type" text, "match_ids" jsonb DEFAULT '[]'::jsonb NOT NULL, "difference_paise" bigint DEFAULT 0 NOT NULL, "note" text, "matched_by" text, "matched_at" timestamp with time zone);--> statement-breakpoint
CREATE INDEX "bank_lines_date" ON "bank_lines" ("txn_date","status");--> statement-breakpoint
CREATE TABLE "gst_vouchers" (
 "id" text PRIMARY KEY NOT NULL, "org_id" text NOT NULL REFERENCES "orgs"("id"), "kind" text NOT NULL, "number" text NOT NULL UNIQUE, "voucher_date" timestamp with time zone NOT NULL, "period" text NOT NULL, "amount_paise" bigint NOT NULL, "taxable_paise" bigint NOT NULL,
 "cgst_paise" bigint DEFAULT 0 NOT NULL, "sgst_paise" bigint DEFAULT 0 NOT NULL, "utgst_paise" bigint DEFAULT 0 NOT NULL, "igst_paise" bigint DEFAULT 0 NOT NULL, "rate_bps" integer NOT NULL, "place_of_supply" text, "snapshot" jsonb NOT NULL,
 "source_key" text NOT NULL UNIQUE, "created_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE INDEX "gst_vouchers_period" ON "gst_vouchers" ("period","org_id");--> statement-breakpoint
CREATE TRIGGER "gst_vouchers_append" BEFORE UPDATE OR DELETE ON "gst_vouchers" FOR EACH ROW EXECUTE FUNCTION acc_append_only();--> statement-breakpoint
CREATE TABLE "store_fee_rules" ("id" text PRIMARY KEY NOT NULL, "scope" text NOT NULL, "scope_id" text NOT NULL, "fee_bps" integer NOT NULL, "effective_from" timestamp with time zone NOT NULL, "note" text, "created_by" text, "created_at" timestamp with time zone DEFAULT now() NOT NULL);--> statement-breakpoint
CREATE INDEX "store_fee_rules_scope" ON "store_fee_rules" ("scope","scope_id","effective_from");--> statement-breakpoint
ALTER TABLE "store_orders" ADD COLUMN "fee_bps" integer, ADD COLUMN "fee_base_paise" bigint, ADD COLUMN "fee_rule" text;--> statement-breakpoint
CREATE TABLE "export_jobs" (
 "id" text PRIMARY KEY NOT NULL, "org_id" text, "kind" text NOT NULL, "params" jsonb NOT NULL, "status" text DEFAULT 'queued' NOT NULL, "file_key" text, "file_name" text, "size_bytes" integer, "error" text, "requested_by" text NOT NULL,
 "created_at" timestamp with time zone DEFAULT now() NOT NULL, "finished_at" timestamp with time zone);--> statement-breakpoint
CREATE INDEX "export_jobs_org" ON "export_jobs" ("org_id","created_at");--> statement-breakpoint
INSERT INTO "gst_service_configs" ("id","service","name","category","sac","rate_bps","pos_rule","effective_from","note") VALUES
 ('gsc_shipping','shipping','Courier and shipping services (forward, RTO, weight, surcharges)','Shipping','996812',1800,'transport_goods','2017-07-01','Existing setting carried over. CA to confirm courier (18%) against the 5% delivery entry of 1 Nov 2026.'),
 ('gsc_same_day','same_day','Same Day local delivery','Shipping','996813',1800,'transport_goods','2017-07-01','CA to confirm SAC, rate and section 9(5) after the 1 Nov 2026 change for delivery services.'),
 ('gsc_notifications','notifications','WhatsApp / SMS / AI call services','Communication','998429',1800,'recipient','2017-07-01','CA to confirm SAC.'),
 ('gsc_store','store','Online Store service fee','Online Store','998439',1800,'recipient','2017-07-01','CA to confirm SAC.'),
 ('gsc_subscription','subscription','Online Store plan / software subscription','Subscription','998439',1800,'recipient','2017-07-01','CA to confirm SAC.'),
 ('gsc_early_cod','early_cod','Early COD service fee','Payments','997159',1800,'recipient','2017-07-01','CA to confirm SAC.'),
 ('gsc_other','other','Marketing and other digital services','Other','998361',1800,'recipient','2017-07-01','CA to confirm SAC.');--> statement-breakpoint
INSERT INTO "org_gst_registrations" ("id","org_id","gstin","legal_name","trade_name","address","is_default")
 SELECT 'gr_' || o."id", o."id", upper(trim(o."gstin")), coalesce(nullif(trim(o."gst_legal_name"),''), o."business_name"), o."business_name", coalesce(o."address",'{}'::jsonb), true FROM "orgs" o WHERE o."gstin" IS NOT NULL AND length(trim(o."gstin")) = 15;
