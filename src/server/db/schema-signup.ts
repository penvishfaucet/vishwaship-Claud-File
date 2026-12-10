import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Staff sign-up by link (migration 0089). One row per link the owner sends. Everything the person types is kept
 * encrypted in `data_enc`; the salary and working terms the owner approves are in `terms_enc`. Uploaded documents
 * are rows in team_files with owner_type "staff_signup".
 * status: invited → draft → submitted → (needs_changes → submitted) → approved | rejected | cancelled
 */
export const staffSignups = pgTable("staff_signups", {
  id: text("id").primaryKey(),
  ref: text("ref").notNull().unique(),
  tokenHash: text("token_hash").notNull().unique(),
  /** The current link, encrypted, so the same link can be emailed again (0090). Null for links made before. */
  tokenEnc: text("token_enc"),
  status: text("status").notNull().default("invited"),
  invitedBy: text("invited_by").notNull(),
  departmentId: text("department_id"),
  jobTitle: text("job_title").notNull().default(""),
  employmentType: text("employment_type").notNull().default("permanent"),
  expiresAt: ts("expires_at").notNull(),
  name: text("name").notNull().default(""),
  email: text("email"),
  mobile: text("mobile"),
  mobileVerifiedAt: ts("mobile_verified_at"),
  mobileVerifyMethod: text("mobile_verify_method"),
  dataEnc: text("data_enc"),
  sectionsDone: jsonb("sections_done").notNull().default([]),
  agreementVersion: integer("agreement_version"),
  agreementSha256: text("agreement_sha256"),
  agreementFileId: text("agreement_file_id"),
  signedName: text("signed_name"),
  signedAt: ts("signed_at"),
  signedIp: text("signed_ip"),
  signedUa: text("signed_ua"),
  submittedAt: ts("submitted_at"),
  reviewNote: text("review_note"),
  reviewedBy: text("reviewed_by"),
  reviewedAt: ts("reviewed_at"),
  termsEnc: text("terms_enc"),
  employeeId: text("employee_id"),
  userId: text("user_id"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [index("staff_signups_status_idx").on(t.status, t.createdAt), index("staff_signups_mobile_idx").on(t.mobile)]);
