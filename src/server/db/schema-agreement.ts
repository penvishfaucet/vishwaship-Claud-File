import { sql } from "drizzle-orm";
import { jsonb, pgSequence, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { orgs } from "./schema";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** Number series of the signed agreements (VS-AGR-2026-0001). */
export const clientAgreementNo = pgSequence("client_agreement_no", { startWith: 1 });

/**
 * Client Services Agreements signed online (migration 0127). Insert only: a row is Vishwaship's copy of what the customer
 * accepted (text, PDF, hashes, who, when, from where). `pdfBase64` is large: leave it out of list queries.
 */
export const clientAgreements = pgTable("client_agreements", {
  id: text("id").primaryKey(),
  number: text("number").notNull(),
  orgId: text("org_id").notNull().references(() => orgs.id),
  version: text("version").notNull(),
  party: jsonb("party").notNull(),
  declarations: jsonb("declarations").notNull(),
  agreementText: text("agreement_text").notNull(),
  textSha256: text("text_sha256").notNull(),
  pdfBase64: text("pdf_base64").notNull(),
  pdfSha256: text("pdf_sha256").notNull(),
  signedByUserId: text("signed_by_user_id").notNull(),
  signedName: text("signed_name").notNull(),
  signedAt: ts("signed_at").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  evidence: jsonb("evidence").notNull(),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("client_agreements_number").on(t.number), uniqueIndex("client_agreements_org_version").on(t.orgId, t.version)]);
