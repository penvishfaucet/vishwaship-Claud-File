import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./schema";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Joining of a staff member (migration 0139): one row per person with the pay terms now offered, the joining mail and
 * how far the person has come. Pay terms are encrypted. The employee ID is employees.employee_code.
 */
export const staffJoinings = pgTable("staff_joinings", {
  userId: text("user_id").primaryKey().references(() => users.id),
  /** Encrypted JoiningTerms (src/lib/staff-joining.ts). */
  termsEnc: text("terms_enc").notNull(),
  /** SHA-256 of the terms: the person signs exactly what was on their screen. */
  termsSha256: text("terms_sha256").notNull(),
  /** New staff only: no admin, CRM or team page opens until the agreement is signed. Never set for people already working. */
  mustSign: boolean("must_sign").notNull().default(false),
  mailTo: text("mail_to"),
  mailStatus: text("mail_status").notNull().default("not_sent"), // not_sent | sent | failed
  mailError: text("mail_error"),
  mailCount: integer("mail_count").notNull().default(0),
  mailedAt: ts("mailed_at"),
  linkExpiresAt: ts("link_expires_at"),
  openedAt: ts("opened_at"),
  /** The signed copy of the CURRENT terms; empty again when the owner offers new terms. */
  signedAt: ts("signed_at"),
  agreementId: text("agreement_id"),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
  // migration 0140 (days are YYYY-MM-DD, India time)
  /** First day that needs a selfie in / out; earlier days of that month are paid in full. */
  attendanceFrom: text("attendance_from"),
  /** Last working day of a person who left. */
  lastDay: text("last_day"),
  /** New staff: the KYC form comes before the agreement. */
  kycRequired: boolean("kyc_required").notNull().default(false),
});

/** KYC of a staff member. Details are encrypted; files are { kind: private storage key }. status: draft | submitted | approved | returned. */
export const staffKyc = pgTable("staff_kyc", {
  userId: text("user_id").primaryKey().references(() => users.id),
  dataEnc: text("data_enc"),
  files: jsonb("files").$type<Record<string, string>>().notNull().default({}),
  status: text("status").notNull().default("draft"),
  note: text("note"),
  submittedAt: ts("submitted_at"),
  reviewedBy: text("reviewed_by"),
  reviewedAt: ts("reviewed_at"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

/** Paid company holidays. */
export const staffHolidays = pgTable("staff_holidays", { day: text("day").primaryKey(), name: text("name").notNull(), createdBy: text("created_by"), createdAt: ts("created_at").notNull().default(sql`now()`) });

/** One person's salary month. open: worked out live · closed: calc_enc is the frozen payslip · paid. Amounts are encrypted. */
export const staffPayMonths = pgTable("staff_pay_months", {
  userId: text("user_id").notNull().references(() => users.id),
  month: text("month").notNull(),
  status: text("status").notNull().default("open"),
  adjustEnc: text("adjust_enc"),
  calcEnc: text("calc_enc"),
  closedBy: text("closed_by"), closedAt: ts("closed_at"),
  paidBy: text("paid_by"), paidAt: ts("paid_at"), paidOn: text("paid_on"), paymentRef: text("payment_ref"), expenseId: text("expense_id"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [primaryKey({ columns: [t.userId, t.month] })]);

/** Signed staff agreements. Insert only. Text and PDF hold the salary, so both are encrypted; the hashes are of the plain content. */
export const staffAgreements = pgTable("staff_agreements", {
  id: text("id").primaryKey(),
  number: text("number").notNull(),
  userId: text("user_id").notNull().references(() => users.id),
  employeeCode: text("employee_code").notNull(),
  version: text("version").notNull(),
  termsEnc: text("terms_enc").notNull(),
  textEnc: text("text_enc").notNull(),
  textSha256: text("text_sha256").notNull(),
  pdfEnc: text("pdf_enc").notNull(),
  pdfSha256: text("pdf_sha256").notNull(),
  signedName: text("signed_name").notNull(),
  signedAt: ts("signed_at").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("staff_agreements_number").on(t.number), index("staff_agreements_user").on(t.userId, t.signedAt)]);
