-- Store photos: where the checked copy in the private file storage is. No row is changed or removed.
ALTER TABLE "store_media" ADD COLUMN IF NOT EXISTS "storage_key" text;
--> statement-breakpoint
ALTER TABLE "store_media" ALTER COLUMN "data" DROP NOT NULL;
