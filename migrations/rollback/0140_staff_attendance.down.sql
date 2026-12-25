-- The three added staff_role values stay (Postgres cannot drop an enum value); move people off them first.
DROP TABLE IF EXISTS "staff_pay_months";
DROP TABLE IF EXISTS "staff_holidays";
DROP TABLE IF EXISTS "staff_kyc";
ALTER TABLE "staff_joinings" DROP COLUMN IF EXISTS "attendance_from", DROP COLUMN IF EXISTS "last_day", DROP COLUMN IF EXISTS "kyc_required";
ALTER TABLE "attendance_days" DROP COLUMN IF EXISTS "in_photo", DROP COLUMN IF EXISTS "out_photo", DROP COLUMN IF EXISTS "in_via", DROP COLUMN IF EXISTS "out_via", DROP COLUMN IF EXISTS "in_note", DROP COLUMN IF EXISTS "out_note", DROP COLUMN IF EXISTS "excused";
ALTER TABLE "users" DROP COLUMN IF EXISTS "extra_roles";
