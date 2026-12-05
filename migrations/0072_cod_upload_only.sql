-- COD received only from files staff upload (owner 2026-12-05). Each upload keeps the courier and the whole file's total.
ALTER TABLE "cod_receipt_imports" ADD COLUMN IF NOT EXISTS "courier" text;--> statement-breakpoint
ALTER TABLE "cod_receipt_imports" ADD COLUMN IF NOT EXISTS "file_rows" integer;--> statement-breakpoint
ALTER TABLE "cod_receipt_imports" ADD COLUMN IF NOT EXISTS "file_total_paise" bigint;--> statement-breakpoint
-- COD recorded automatically (Shipmozo panel / Velocity API / Delhivery mail: no staff uploader) and not yet in a
-- payout is removed: those orders go back to "delivered, not received" until their courier file is uploaded.
DELETE FROM "cod_receipts" r
 WHERE r."import_id" IN (SELECT "id" FROM "cod_receipt_imports" WHERE "created_by" IS NULL)
   AND NOT EXISTS (SELECT 1 FROM "cod_remittance_items" i WHERE i."shipment_id" = r."shipment_id");--> statement-breakpoint
DELETE FROM "cod_receipt_imports" i
 WHERE i."created_by" IS NULL AND NOT EXISTS (SELECT 1 FROM "cod_receipts" r WHERE r."import_id" = i."id");
