CREATE TABLE "cod_carrier_receipts" (
	"shipment_id" text PRIMARY KEY NOT NULL,
	"amount_paise" bigint NOT NULL,
	"expected_paise" bigint NOT NULL,
	"reference" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"recorded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cod_carrier_receipts" ADD CONSTRAINT "cod_carrier_receipts_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cod_carrier_receipt_ref" ON "cod_carrier_receipts" USING btree ("reference");