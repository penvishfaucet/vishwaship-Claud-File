-- Franchise invoicing (owner 2026-11-29): for a franchise on the "franchise" billing model, Vishwaship invoices the
-- franchise (its buy price) and the franchise invoices its own customers (their price), under the franchise's GSTIN and
-- its own number series. Money still comes into the customer's Vishwaship wallet; the franchise is paid its margin + the
-- GST on it. billing_documents now also holds documents issued BY a franchise (issuer_franchise_id) and documents
-- issued TO a franchise (recipient_franchise_id, no customer org).
ALTER TABLE "billing_documents" ALTER COLUMN "org_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "issuer_franchise_id" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "recipient_franchise_id" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "supplier_name" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN IF NOT EXISTS "supplier_address" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_documents_issuer_fr" ON "billing_documents" USING btree ("issuer_franchise_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_documents_recipient_fr" ON "billing_documents" USING btree ("recipient_franchise_id");--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "billing_model" text DEFAULT 'vishwaship' NOT NULL;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "billing_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "legal_name" text;--> statement-breakpoint
ALTER TABLE "franchises" ADD COLUMN IF NOT EXISTS "invoice_prefix" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "franchises_invoice_prefix" ON "franchises" USING btree ("invoice_prefix") WHERE "invoice_prefix" is not null;
