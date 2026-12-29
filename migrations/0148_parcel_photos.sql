-- Weight and size photos of a packed parcel, uploaded by the customer before pickup (owner 2026-12-29): proof for a weight dispute.
-- The files are in private storage; rows and files are deleted 4 days after delivery. Additive only. Rollback: rollback/0148_parcel_photos.sql
CREATE TABLE IF NOT EXISTS "parcel_photos" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id"),
  "order_id" text NOT NULL REFERENCES "orders"("id"),
  "shipment_id" text NOT NULL REFERENCES "shipments"("id"),
  "kind" text NOT NULL,
  "file_key" text NOT NULL,
  "mime" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "created_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "parcel_photos_shipment" ON "parcel_photos" ("shipment_id");
