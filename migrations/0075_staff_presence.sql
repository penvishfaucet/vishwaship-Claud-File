-- Team Live (owner 2026-12-06): the owner sees which salesman is online right now and how long each worked today.
-- One row per staff member per IST day; the admin panel sends a heartbeat every minute while it is open on screen.
CREATE TABLE IF NOT EXISTS "staff_presence" (
	"user_id" text NOT NULL,
	"day" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_active_at" timestamp with time zone,
	"active_minutes" integer DEFAULT 0 NOT NULL,
	"last_path" text,
	CONSTRAINT "staff_presence_pk" PRIMARY KEY("user_id","day")
);
