-- App beta feedback (owner 2026-12-14): customers try the test app before the Play Store / App Store launch and send
-- feedback from /download-app/. Shown in Admin → App Notifications. Additive only. Rollback: rollback/0111_app_feedback.down.sql
CREATE TABLE IF NOT EXISTS "app_feedback" (
  "id" text PRIMARY KEY NOT NULL,
  "rating" integer NOT NULL,
  "message" text NOT NULL,
  "name" text,
  "contact" text,
  "phone_os" text,
  "user_id" text,
  "org_id" text,
  "ip" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
