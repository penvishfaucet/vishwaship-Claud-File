import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { accountParty, AGREEMENT_SETTING, AGREEMENT_VERSION, type AgreementMode, type AgreementSetting, agreementText, ASK_LABEL, type AskField, BOOKING_MESSAGE, DECLARATIONS, MODE_TEXT, type Party, STILL_VALID } from "@/lib/client-agreement";
import { type Addr, formatAddress } from "@/lib/company";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { agreementPdf } from "./client-agreement-pdf";

/**
 * Client Services Agreement (owner 2026-12-22): the customer reads it to the end, accepts it, and the exact text, a PDF
 * and the signing record are stored once and never edited. Vishwaship opens it in Admin → Client Agreements, the customer
 * in Profile → Client Agreement.
 */
const A = schema.clientAgreements;
const hash = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");
/** Everything except the text and the PDF, for lists and pages. */
const brief = { id: A.id, number: A.number, orgId: A.orgId, version: A.version, party: A.party, signedName: A.signedName, signedAt: A.signedAt, ip: A.ip, textSha256: A.textSha256, pdfSha256: A.pdfSha256 };

export async function agreementSetting(): Promise<AgreementSetting> {
  const db = await getDb();
  const [r] = await db.select({ value: schema.pricingSettings.value }).from(schema.pricingSettings).where(eq(schema.pricingSettings.key, AGREEMENT_SETTING));
  const v = (r?.value ?? {}) as Partial<AgreementSetting>;
  return { mode: v.mode && v.mode in MODE_TEXT ? v.mode : "off", since: v.since ?? null };
}
export async function saveAgreementMode(mode: AgreementMode, staffId: string) {
  if (!(mode in MODE_TEXT)) throw new Error("Choose one of the options");
  const old = await agreementSetting();
  // the "new customers" rule keeps its first start date when it is saved again
  const value: AgreementSetting = { mode, since: mode === "new" ? (old.mode === "new" && old.since) || new Date().toISOString() : null };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: AGREEMENT_SETTING, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId: staffId, actorKind: "staff", action: "client_agreement.mode", details: { from: old.mode, to: mode } });
}

export async function latestAgreement(orgId: string) {
  const db = await getDb();
  const [r] = await db.select(brief).from(A).where(eq(A.orgId, orgId)).orderBy(desc(A.signedAt)).limit(1);
  return r ?? null;
}
export async function agreementsOf(orgId: string) {
  const db = await getDb();
  return db.select(brief).from(A).where(eq(A.orgId, orgId)).orderBy(desc(A.signedAt));
}

const mustSign = (s: AgreementSetting, orgCreatedAt: Date) => s.mode === "all" || (s.mode === "new" && !!s.since && orgCreatedAt >= new Date(s.since));

/** What the portal shows: `ask` = show the reminder; `must` = bookings wait for it. */
export async function agreementState(org: { id: string; createdAt: Date }) {
  const [setting, latest] = await Promise.all([agreementSetting(), latestAgreement(org.id)]);
  const current = !!latest && STILL_VALID.includes(latest.version);
  return { mode: setting.mode, latest, current, ask: setting.mode !== "off" && !current, must: !latest && mustSign(setting, org.createdAt) };
}

/** The client's details from the account: business, GST, address (or the default pickup address), user name, mobile and email. */
export async function agreementInit(org: typeof schema.orgs.$inferSelect, userId: string, typed: Partial<Record<AskField, unknown>> = {}) {
  const db = await getDb(), w = schema.warehouses;
  const [[u], homes] = await Promise.all([
    db.select({ name: schema.users.name, mobile: schema.users.mobile, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, userId)),
    db.select({ line1: w.line1, line2: w.line2, city: w.city, state: w.state, pincode: w.pincode }).from(w).where(and(eq(w.orgId, org.id), eq(w.active, true))).orderBy(desc(w.isDefault), w.createdAt).limit(1),
  ]);
  return accountParty({ merchantId: org.merchantId, businessName: org.businessName, gstLegalName: org.gstLegalName, gstin: org.gstin, addresses: [formatAddress(org.address as Addr | null), formatAddress(homes[0])], name: u?.name, mobile: u?.mobile, email: u?.email }, typed);
}

/** Before every booking: the message when the customer still has to sign, otherwise null. An older signed version is enough. */
export async function agreementBookingBlock(orgId: string): Promise<string | null> {
  const s = await agreementSetting();
  if (s.mode !== "all" && s.mode !== "new") return null;
  const db = await getDb();
  const [org] = await db.select({ createdAt: schema.orgs.createdAt }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  if (!org || !mustSign(s, org.createdAt)) return null;
  const [signed] = await db.select({ id: A.id }).from(A).where(eq(A.orgId, orgId)).limit(1);
  return signed ? null : BOOKING_MESSAGE;
}

export type SignInput = { version?: unknown; party?: unknown; accepted?: unknown; readToEnd?: unknown; readSeconds?: unknown };
type Signer = { orgId: string; userId: string; impersonatorId: string | null; ip: string; userAgent: string };
export type SignResult = { ok: true; id: string; number: string } | { ok: false; code: "validation_error" | "forbidden" | "conflict"; message: string; field?: string };

export async function signAgreement(i: SignInput, by: Signer): Promise<SignResult> {
  const no = (message: string, field?: string, code: "validation_error" | "forbidden" | "conflict" = "validation_error"): SignResult => ({ ok: false, code, message, field });
  // only the customer may accept: never staff or a franchise working inside the customer's account
  if (by.impersonatorId) return no("Only the customer can sign this agreement, from their own login.", undefined, "forbidden");
  if ((await agreementSetting()).mode === "off") return no("The agreement is not open for signing yet.", undefined, "forbidden");
  if (i.version !== AGREEMENT_VERSION) return no("The agreement was updated. Please reload the page and read the new version.", undefined, "conflict");
  if (i.readToEnd !== true) return no("Please scroll and read the agreement to the end first.");
  if (!Array.isArray(i.accepted) || i.accepted.length !== DECLARATIONS.length || !i.accepted.every((x) => x === true)) return no("Please tick the box to accept the agreement.");
  const db = await getDb();
  const [[org], [user]] = await Promise.all([
    db.select().from(schema.orgs).where(eq(schema.orgs.id, by.orgId)),
    db.select().from(schema.users).where(and(eq(schema.users.id, by.userId), eq(schema.users.orgId, by.orgId))),
  ]);
  if (!org || !user) return no("Please log in again.", undefined, "forbidden");
  const [done] = await db.select({ id: A.id, number: A.number }).from(A).where(and(eq(A.orgId, org.id), inArray(A.version, [...STILL_VALID]))).orderBy(desc(A.signedAt)).limit(1);
  if (done) return { ok: true, ...done };

  // the details come from the account, never from the browser; what the customer saw must be the same
  const shown = (i.party ?? {}) as Partial<Party>, { party, ask } = await agreementInit(org, user.id, shown);
  for (const k of ask) if (!party[k]) return no(`Enter: ${ASK_LABEL[k]}`, k);
  if (agreementText({ ...party, ...shown }) !== agreementText(party)) return no("Your account details changed. Please reload the page and check them.", undefined, "conflict");

  const signedAt = new Date(), text = agreementText(party), textSha256 = hash(text);
  const seq = await db.execute(sql`select nextval('client_agreement_no')::int as n`) as unknown as { rows?: Array<{ n: number }> } & Array<{ n: number }>;
  const n = (seq.rows ?? seq)[0].n;
  const year = signedAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", year: "numeric" });
  const number = `VS-AGR-${year}-${String(n).padStart(4, "0")}`;
  const device = by.userAgent.slice(0, 300) || "Not given";
  const pdf = await agreementPdf(party, { number, signedAt, name: party.signatoryName, accountId: org.id, accountEmail: user.email ?? "", accountMobile: user.mobile ?? "", kycStatus: org.kycStatus.replace(/_/g, " "), ip: by.ip, device, textSha256 });
  const readSeconds = Math.max(0, Math.min(86_400, Math.round(Number(i.readSeconds) || 0)));
  const id = newId("agr");
  const [row] = await db.insert(A).values({
    id, number, orgId: org.id, version: AGREEMENT_VERSION, party, declarations: DECLARATIONS, agreementText: text, textSha256, pdfBase64: pdf.toString("base64"), pdfSha256: hash(pdf),
    signedByUserId: user.id, signedName: party.signatoryName, signedAt, ip: by.ip, userAgent: device,
    // scroll and time are what the customer's browser reported
    evidence: { scrolledToEnd: true, readSeconds, accountName: org.businessName, accountEmail: user.email, accountMobile: user.mobile, emailVerifiedAt: user.emailVerifiedAt, mobileVerifiedAt: user.mobileVerifiedAt, accountGstin: org.gstin, kycStatus: org.kycStatus },
  }).onConflictDoNothing({ target: [A.orgId, A.version] }).returning({ number: A.number });
  if (!row) { const l = await latestAgreement(org.id); return { ok: true, id: l!.id, number: l!.number }; } // pressed twice: the first copy counts
  await audit({ actorUserId: user.id, actorKind: "customer", orgId: org.id, action: "client_agreement.signed", targetType: "client_agreement", targetId: id, details: { number, version: AGREEMENT_VERSION, textSha256, ip: by.ip } });
  return { ok: true, id, number };
}

/** The stored PDF, checked against its hash. `orgId` limits it to that customer. */
export async function agreementFile(id: string, orgId?: string): Promise<{ number: string; pdf: Buffer } | null> {
  const db = await getDb();
  const [r] = await db.select({ number: A.number, b64: A.pdfBase64, sha: A.pdfSha256 }).from(A).where(orgId ? and(eq(A.id, id), eq(A.orgId, orgId)) : eq(A.id, id));
  if (!r) return null;
  const pdf = Buffer.from(r.b64, "base64");
  if (hash(pdf) !== r.sha) throw new Error(`Agreement ${r.number}: the stored PDF does not match its hash`);
  return { number: r.number, pdf };
}

/** Every signed PDF for one download, named with the agreement number and the client. A copy that fails its hash check is left out and a note says so. */
export async function allAgreementFiles(): Promise<Array<{ name: string; data: Buffer | string }>> {
  const db = await getDb();
  const rows = await db.select({ number: A.number, party: A.party, b64: A.pdfBase64, sha: A.pdfSha256 }).from(A).orderBy(A.number);
  return rows.map((r) => {
    const data = Buffer.from(r.b64, "base64");
    if (hash(data) !== r.sha) {
      console.error(`[agreement] ${r.number}: the stored PDF does not match its hash`);
      return { name: `${r.number} NOT INCLUDED.txt`, data: `The stored PDF of ${r.number} does not match its saved SHA-256 (${r.sha}), so it was left out.` };
    }
    const who = (r.party as Party).legalName.replace(/[^\p{L}\p{M}\p{N} ._-]/gu, "").trim().slice(0, 60);
    return { name: `${r.number}${who ? ` ${who}` : ""}.pdf`, data };
  });
}

/** Admin list: every customer with their latest signed agreement; not-signed first is up to the page's filter. */
export async function agreementRows() {
  const db = await getDb();
  const [orgs, signed] = await Promise.all([
    db.select({ id: schema.orgs.id, merchantId: schema.orgs.merchantId, businessName: schema.orgs.businessName, gstin: schema.orgs.gstin, kycStatus: schema.orgs.kycStatus, createdAt: schema.orgs.createdAt }).from(schema.orgs).orderBy(desc(schema.orgs.createdAt)),
    db.select(brief).from(A).orderBy(desc(A.signedAt)),
  ]);
  const by = new Map<string, (typeof signed)[number]>();
  for (const s of signed) if (!by.has(s.orgId)) by.set(s.orgId, s);
  return orgs.map((o) => ({ ...o, agreement: by.get(o.id) ?? null }));
}
