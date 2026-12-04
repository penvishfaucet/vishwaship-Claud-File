-- Support tickets: the customer's rating of the support (1-5 stars) and a comment, asked when the ticket is resolved / closed.
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "rating" integer;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "feedback" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "rated_at" timestamp with time zone;
