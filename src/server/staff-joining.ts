import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { DIRECT_AGREEMENT_VERSION } from "@/lib/team/staff-agreement";
import { commissionWords, dayText, istToday, joiningAgreement, type JoiningTerms, type JoinStep, parseTerms, plainEnglish, ROLE_TITLES, TERMS_DEFAULT, type TermsInput } from "@/lib/staff-joining";
import type { KycData } from "@/lib/staff-kyc";
import { istDate, istMinutes, minutesOf } from "@/lib/staff-pay";
import { audit } from "@/server/audit";
import { ALL_ROLES, hasRole, joinRoles, rolesOf, type StaffRole } from "@/server/auth/rbac";
import { staffMfaOn } from "@/server/auth/staff-mfa";
import { salesSettings } from "@/server/crm/sales";
import { getDb, schema } from "@/server/db/client";
import { sendEmail } from "@/server/email/service";
import { decrypt, decryptJson, encrypt, encryptJson, sha256 } from "@/server/security/crypto";
import { rateLimit } from "@/server/security/rate-limit";
import type { Tx } from "@/server/team/events";
import { nextCounter } from "@/server/team/hiring/core";
import { newId, randomToken } from "@/server/util/ids";
import { staffAgreementPdf } from "./staff-joining-pdf";

/**
 * Staff joining (owner 2026-12-25). Admin → Staff & Roles: the owner adds a person with their pay terms → employee ID,
 * branded mail with a one-time link to set their own password, then they read and sign their agreement online. The
 * signed text and PDF are stored once, encrypted (they hold the salary), and never edited.
 * A new person cannot open any staff page before signing (session.ts, must_sign); people already working are never stopped.
 */
const J = schema.staffJoinings, A = schema.staffAgreements, U = schema.users, E = schema.employees;
export const LINK_HOURS = 72;
export class JoiningError extends Error {}
const hash = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");
const appUrl = () => (process.env.APP_URL ?? (process.env.NODE_ENV === "production" ? "https://vishwaship.in" : "http://localhost:3000")).replace(/\/+$/, "");
type User = typeof U.$inferSelect;
type Joining = typeof J.$inferSelect;
export const STAFF_ROLES: StaffRole[] = ["sales", "finance", "marketing", "support", "operations", "manager", "hr", "ca", "readonly", "owner"];
/** Main role + further roles from a form, checked. Null when something is not a role; the owner never has extra roles. */
export function cleanRoles(role: unknown, extra: unknown): { main: StaffRole; extra: StaffRole[] } | null {
  const main = String(role ?? "") as StaffRole, list = (Array.isArray(extra) ? extra : []).map(String) as StaffRole[];
  if (![main, ...list].every((r) => ALL_ROLES.includes(r)) || list.includes("owner")) return null;
  return { main, extra: main === "owner" ? [] : [...new Set(list)].filter((r) => r !== main) };
}

/** 10-digit Indian mobile (the form Firebase OTP login returns), "" when empty, null when invalid. */
export const cleanMobile = (v: unknown) => {
  const d = String(v ?? "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  return !d ? "" : /^[6-9]\d{9}$/.test(d) ? d : null;
};
const cleanEmail = (v: unknown) => { const e = String(v ?? "").trim().toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 160 ? e : null; };

// ------------------------------------------------------------------ employee ID

/** The person's employee ID; gives the next one when there is none yet. */
async function employeeOf(tx: Tx, u: { id: string; active: boolean; createdAt: Date }): Promise<typeof E.$inferSelect> {
  const [have] = await tx.select().from(E).where(eq(E.userId, u.id));
  if (have) return have;
  const code = `VS-${String(await nextCounter(tx, "employee")).padStart(4, "0")}`;
  await tx.insert(E).values({ id: newId("emp"), employeeCode: code, userId: u.id, status: u.active ? "active" : "exited", source: "existing_staff", joinedAt: u.createdAt }).onConflictDoNothing({ target: E.userId });
  const [e] = await tx.select().from(E).where(eq(E.userId, u.id));
  return e;
}

// ------------------------------------------------------------------ lists

export function stepOf(u: Pick<User, "mustResetPassword">, j: Pick<Joining, "signedAt" | "mailStatus" | "openedAt"> | null): JoinStep {
  if (!j) return "none";
  if (j.signedAt) return "signed";
  if (j.mailStatus === "failed") return "failed";
  if (j.mailStatus !== "sent") return "not_sent";
  return !u.mustResetPassword ? "password_set" : j.openedAt ? "opened" : "sent";
}

/** Every staff login with employee ID and joining state. A login made another way (first owner) gets its ID here. */
export async function staffList() {
  const db = await getDb();
  const read = () => db.select({ u: U, code: E.employeeCode, j: J }).from(U).leftJoin(E, eq(E.userId, U.id)).leftJoin(J, eq(J.userId, U.id)).where(eq(U.kind, "staff")).orderBy(U.createdAt, U.id);
  let rows = await read();
  const missing = rows.filter((r) => !r.code);
  if (missing.length) {
    for (const r of missing) await db.transaction((tx) => employeeOf(tx as unknown as Tx, r.u));
    rows = await read();
  }
  return rows.map((r) => ({ user: r.u, code: r.code!, joining: r.j, step: stepOf(r.u, r.j) }));
}

const brief = { id: A.id, number: A.number, signedName: A.signedName, signedAt: A.signedAt, employeeCode: A.employeeCode, ip: A.ip };
export async function staffCard(userId: string) {
  const db = await getDb();
  const [u] = await db.select().from(U).where(and(eq(U.id, userId), eq(U.kind, "staff")));
  if (!u) return null;
  const [emp, [j], signed, [kyc]] = await Promise.all([db.transaction((tx) => employeeOf(tx as unknown as Tx, u)), db.select().from(J).where(eq(J.userId, userId)), db.select(brief).from(A).where(eq(A.userId, userId)).orderBy(desc(A.signedAt)), db.select().from(schema.staffKyc).where(eq(schema.staffKyc.userId, userId))]);
  return { role: joinRoles(u.staffRole, u.extraRoles), kyc: kyc ?? null, user: u, employee: emp, joining: j ?? null, terms: j ? readTerms(j.termsEnc) : null, step: stepOf(u, j ?? null), signed };
}

/** Stored terms; fields added later get their default. */
export const readTerms = (enc: string): JoiningTerms => ({ ...TERMS_DEFAULT, jobTitle: "", startDay: "", ...decryptJson<Partial<JoiningTerms>>(enc) });

/** The sales commission in words, exactly as the portal will pay it. */
async function withRepWords(t: JoiningTerms, userId?: string): Promise<JoiningTerms> {
  if (!t.rep) return t;
  const db = await getDb();
  const [s, [r]] = await Promise.all([salesSettings(), userId ? db.select().from(schema.salesReps).where(eq(schema.salesReps.userId, userId)) : Promise.resolve([])]);
  const out = { ...t, repWords: commissionWords({ ...s, shareBps: Math.round(t.rep.sharePct * 100), bonusPaise: t.rep.bonus * 100, months: t.rep.months }, !!r?.isManager) };
  if (!out.salary && !out.commission && !out.repWords) throw new JoiningError("Enter a monthly salary or a commission above 0. The agreement must say how the person is paid.");
  return out;
}
/** The agreed commission becomes the rule the portal pays by. */
async function applyRep(tx: Tx, userId: string, t: JoiningTerms) {
  if (!t.rep) return;
  const v = { shareBps: Math.round(t.rep.sharePct * 100), bonusPaise: t.rep.bonus * 100, months: t.rep.months, updatedAt: new Date() };
  await tx.insert(schema.salesReps).values({ userId, ...v }).onConflictDoUpdate({ target: schema.salesReps.userId, set: v });
}
/** First day with selfie attendance: today when the person can still be on time, else tomorrow; never before the joining date. */
function attendanceStart(t: JoiningTerms, now = new Date()) {
  const today = istDate(now), day = istMinutes(now) <= minutesOf(t.timeFrom) + t.graceMinutes ? today : istDate(new Date(+now + 86_400_000));
  return day > t.startDay ? day : t.startDay;
}

/** What the form starts with, per role: job title, and for sales the commission rule the portal really pays. */
export async function termsDefaults(userId?: string) {
  const db = await getDb();
  const [s, [rep]] = await Promise.all([salesSettings(), userId ? db.select().from(schema.salesReps).where(eq(schema.salesReps.userId, userId)) : Promise.resolve([])]);
  const own = { ...s, shareBps: rep?.shareBps ?? s.shareBps, bonusPaise: rep?.bonusPaise ?? s.bonusPaise, months: rep?.months ?? s.months };
  return { terms: { ...TERMS_DEFAULT, jobTitle: "", startDay: istToday(), rep: { sharePct: own.shareBps / 100, bonus: Math.round(own.bonusPaise / 100), months: own.months } }, titles: ROLE_TITLES, freightPct: (rep?.isManager ? own.mgrFreightBps : own.freightBps) / 100 };
}

// ------------------------------------------------------------------ add a person, change the terms

const termsRow = (t: JoiningTerms) => ({ termsEnc: encryptJson(t), termsSha256: hash(JSON.stringify(t)) });
const isUnique = (e: unknown) => (e as { code?: string }).code === "23505" || (e as { cause?: { code?: string } }).cause?.code === "23505" || /unique|duplicate/i.test((e as Error).message ?? "");

export async function addStaff(actorId: string, i: { name: unknown; email: unknown; mobile: unknown; role: unknown; extra?: unknown; terms: TermsInput }) {
  const name = plainEnglish(i.name), email = cleanEmail(i.email), mobile = cleanMobile(i.mobile), roles = cleanRoles(i.role, i.extra);
  if (name === null) throw new JoiningError("Write the name in English letters (it is printed on the agreement).");
  if (name.length < 2 || name.length > 80) throw new JoiningError("Enter the person's full name.");
  if (!email) throw new JoiningError("Enter a valid email address. The joining mail goes there.");
  if (mobile === null) throw new JoiningError("Enter a valid 10-digit Indian mobile number (or leave it empty).");
  if (!roles) throw new JoiningError("Choose at least one role.");
  if (!mobile && (await staffMfaOn())) throw new JoiningError("OTP login is ON, so every staff member needs a mobile number.");
  const parsed = parseTerms(i.terms);
  if (!parsed.ok) throw new JoiningError(parsed.message);
  const t = { terms: await withRepWords(parsed.terms) };
  const db = await getDb();
  const id = newId("usr");
  try {
    await db.transaction(async (txx) => {
      const tx = txx as unknown as Tx;
      const [dup] = await tx.select({ id: U.id }).from(U).where(and(eq(U.kind, "staff"), eq(U.email, email)));
      if (dup) throw new JoiningError("A staff member with this email already exists.");
      const [dm] = mobile ? await tx.select({ id: U.id }).from(U).where(and(eq(U.kind, "staff"), eq(U.mobile, mobile))) : [];
      if (dm) throw new JoiningError("Another staff member already has this mobile number.");
      await tx.insert(U).values({ id, kind: "staff", name, email, mobile: mobile || null, staffRole: roles.main, extraRoles: roles.extra, mustResetPassword: true });
      const e = await employeeOf(tx, { id, active: true, createdAt: new Date() });
      await tx.update(E).set({ jobTitle: t.terms.jobTitle, employmentType: t.terms.employmentType, startDate: startOf(t.terms) }).where(eq(E.id, e.id));
      await tx.insert(J).values({ userId: id, ...termsRow(t.terms), mustSign: true, kycRequired: true, createdBy: actorId });
    });
  } catch (e) {
    if (!(e instanceof JoiningError) && isUnique(e)) throw new JoiningError("A staff member with this email or mobile already exists.");
    throw e;
  }
  await audit({ actorUserId: actorId, actorKind: "staff", action: "staff.invite", targetType: "user", targetId: id, details: { role: roles.main, extra: roles.extra } });
  return { id, mail: await sendJoiningMail(actorId, id) };
}
const startOf = (t: JoiningTerms) => new Date(`${t.startDay}T09:00:00+05:30`);

/** New or changed pay terms. After a signature this offers new terms: the old copy stays, the person signs again and keeps working meanwhile. */
export async function saveStaffTerms(actorId: string, userId: string, input: TermsInput) {
  const parsed = parseTerms(input);
  if (!parsed.ok) throw new JoiningError(parsed.message);
  const t = { terms: await withRepWords(parsed.terms, userId) };
  const db = await getDb();
  const [u] = await db.select().from(U).where(and(eq(U.id, userId), eq(U.kind, "staff")));
  if (!u) throw new JoiningError("Staff member not found.");
  const row = termsRow(t.terms);
  const changed = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const [j] = await tx.select().from(J).where(eq(J.userId, userId)).for("update");
    if (j && j.termsSha256 === row.termsSha256) return false;
    if (!j) await tx.insert(J).values({ userId, ...row, createdBy: actorId });
    else await tx.update(J).set({ ...row, signedAt: null, agreementId: null, ...(j.signedAt ? { mailStatus: "not_sent", mailError: null, openedAt: null } : {}), updatedAt: new Date() }).where(eq(J.userId, userId));
    return true;
  });
  // pay is never written to the audit log
  if (changed) await audit({ actorUserId: actorId, actorKind: "staff", action: "staff.terms_saved", targetType: "user", targetId: userId });
  return changed;
}

/** Owner lets a new person work before signing (their agreement stays open). */
export async function waiveSigning(actorId: string, userId: string) {
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const [j] = await tx.select().from(J).where(eq(J.userId, userId)).for("update");
    if (!j) return;
    const t = readTerms(j.termsEnc);
    await tx.update(J).set({ mustSign: false, attendanceFrom: j.attendanceFrom ?? attendanceStart(t), updatedAt: new Date() }).where(eq(J.userId, userId));
    await applyRep(tx, userId, t);
  });
  await audit({ actorUserId: actorId, actorKind: "staff", action: "staff.sign_later", targetType: "user", targetId: userId });
}

// ------------------------------------------------------------------ mail

export type MailResult = { ok: boolean; message: string; link?: string };
const detailsOf = (u: User, code: string, t: JoiningTerms) => [`Name: ${u.name}`, `Employee ID: ${code}`, `Role: ${t.jobTitle}`, `Login ID: ${u.email}`, ...(u.mobile ? [`Mobile: +91 ${u.mobile}`] : []), `Joining date: ${dayText(t.startDay)}`, `Place of work: ${t.workPlace}`, `Weekly off: ${t.weeklyOff}`].join("\n");

/**
 * "Send" / "Send again". Who never signed in gets the mail with a fresh one-time password link (older links stop working);
 * who can already sign in gets the link to the agreement; who has signed gets the signed copy again.
 */
export async function sendJoiningMail(actorId: string, userId: string, newEmail?: unknown): Promise<MailResult> {
  const db = await getDb();
  let [u] = await db.select().from(U).where(and(eq(U.id, userId), eq(U.kind, "staff")));
  const [j] = await db.select().from(J).where(eq(J.userId, userId));
  if (!u || !j) return { ok: false, message: "Save the pay terms first." };
  if (!u.active) return { ok: false, message: "This login is deactivated. Activate it first." };
  const [seen] = await db.select({ id: schema.sessions.id }).from(schema.sessions).where(eq(schema.sessions.userId, userId)).limit(1);
  const invite = u.mustResetPassword && !seen && !j.signedAt;
  if (newEmail !== undefined && String(newEmail).trim().toLowerCase() !== u.email) {
    const email = cleanEmail(newEmail);
    if (!email) return { ok: false, message: "Enter a valid email address." };
    if (!invite) return { ok: false, message: "This person already signs in with this email, so it cannot be changed here." };
    try { [u] = await db.update(U).set({ email }).where(eq(U.id, userId)).returning(); } catch (e) { if (isUnique(e)) return { ok: false, message: "A staff member with this email already exists." }; throw e; }
    await audit({ actorUserId: actorId, actorKind: "staff", action: "staff.email_corrected", targetType: "user", targetId: userId });
  }
  if (!u.email) return { ok: false, message: "This person has no email address." };
  if (!(await rateLimit(`staffjoin:mail:${userId}:${hash(u.email).slice(0, 12)}`, 1, 20)).ok) return { ok: false, message: "A mail was sent a few seconds ago. Please wait 20 seconds." };
  if (j.signedAt && j.agreementId) return mailSignedCopy(u, j.agreementId);

  const emp = await db.transaction((tx) => employeeOf(tx as unknown as Tx, u));
  const terms = readTerms(j.termsEnc);
  const base = { customer_name: u.name, login_link: `${appUrl()}/admin/login/`, details_title: "Your joining details", details_block: detailsOf(u, emp.employeeCode, terms) };
  let link = `${appUrl()}/admin/joining/`, expires: Date | null = null;
  if (invite) {
    const token = randomToken(32);
    expires = new Date(Date.now() + LINK_HOURS * 3600_000);
    await db.transaction(async (tx) => {
      await tx.update(schema.oneTimeTokens).set({ usedAt: new Date() }).where(and(eq(schema.oneTimeTokens.userId, userId), eq(schema.oneTimeTokens.purpose, "staff_invite"), isNull(schema.oneTimeTokens.usedAt)));
      await tx.insert(schema.oneTimeTokens).values({ id: sha256(token), userId, purpose: "staff_invite", expiresAt: expires! });
    });
    link = `${appUrl()}/admin/setup-password/?token=${token}`;
  }
  const r = await sendEmail({ event: invite ? "staff_joining" : "staff_agreement_ready", to: u.email, toKind: "signup", vars: { ...base, tracking_link: link, valid_hours: String(LINK_HOURS) } })
    .catch((e: Error) => ({ status: "failed" as const, error: e.message }));
  const ok = r.status === "sent";
  await db.update(J).set({ mailTo: u.email, mailStatus: ok ? "sent" : "failed", mailError: ok ? null : (r.error ?? "Not sent").slice(0, 300), mailCount: sql`${J.mailCount} + 1`, mailedAt: new Date(), linkExpiresAt: expires, openedAt: null, updatedAt: new Date() }).where(eq(J.userId, userId));
  await audit({ actorUserId: actorId, actorKind: "staff", action: "staff.joining_mail", targetType: "user", targetId: userId, details: { kind: invite ? "invite" : "agreement", status: r.status } });
  return { ok, message: ok ? `Mail sent to ${u.email}.` : `Mail NOT sent to ${u.email}: ${r.error ?? "unknown reason"}`, ...(invite ? { link } : {}) };
}

/** The signed PDF by mail. Also rebuilds the attachment for "Retry" in Email Logs. */
export async function signedAgreementAttachment(agreementId: string) {
  const f = await staffAgreementFile(agreementId);
  return f ? [{ filename: `${f.number}.pdf`, content: f.pdf.toString("base64") }] : undefined;
}
async function mailSignedCopy(u: User, agreementId: string): Promise<MailResult> {
  const db = await getDb();
  const [a] = await db.select(brief).from(A).where(eq(A.id, agreementId));
  if (!a || !u.email) return { ok: false, message: "Signed agreement not found." };
  const r = await sendEmail({ event: "staff_agreement_signed", to: u.email, toKind: "signup", attachments: await signedAgreementAttachment(agreementId),
    vars: { customer_name: u.name, agreement_number: a.number, document_id: a.id, tracking_link: `${appUrl()}/admin/joining/`, details_title: "Signed agreement", details_block: [`Agreement no.: ${a.number}`, `Employee ID: ${a.employeeCode}`, `Signed by: ${a.signedName}`].join("\n") } })
    .catch((e: Error) => ({ status: "failed" as const, error: e.message }));
  return r.status === "sent" ? { ok: true, message: `Signed copy sent to ${u.email}.` } : { ok: false, message: `Signed copy NOT sent: ${r.error ?? "unknown reason"}` };
}

// ------------------------------------------------------------------ the link in the mail

/** Whose link this is: ready, used, expired or unknown. Reading it changes nothing (mail scanners open links too). */
export async function joiningLink(token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const db = await getDb();
  const [r] = await db.select({ t: schema.oneTimeTokens, u: U, code: E.employeeCode, j: J }).from(schema.oneTimeTokens).innerJoin(U, eq(U.id, schema.oneTimeTokens.userId)).leftJoin(E, eq(E.userId, U.id)).leftJoin(J, eq(J.userId, U.id)).where(eq(schema.oneTimeTokens.id, sha256(token)));
  if (!r) return null;
  const state = r.t.usedAt ? "used" as const : r.t.expiresAt < new Date() ? "expired" as const : "ready" as const;
  return { state, name: r.u.name, email: r.u.email ?? "", code: r.code, jobTitle: r.j ? decryptJson<JoiningTerms>(r.j.termsEnc).jobTitle : "", invited: !!r.j };
}
/** Called by the page once it runs in a real browser. */
export async function markLinkOpened(token: string) {
  const db = await getDb();
  const [t] = await db.select({ userId: schema.oneTimeTokens.userId }).from(schema.oneTimeTokens).where(and(eq(schema.oneTimeTokens.id, sha256(token)), eq(schema.oneTimeTokens.purpose, "staff_invite"), isNull(schema.oneTimeTokens.usedAt), gt(schema.oneTimeTokens.expiresAt, new Date())));
  if (t) await db.update(J).set({ openedAt: new Date() }).where(and(eq(J.userId, t.userId), isNull(J.openedAt)));
}
/** The person with a session opened their own page: that counts as opened too. */
export async function markPageOpened(userId: string) {
  await (await getDb()).update(J).set({ openedAt: new Date() }).where(and(eq(J.userId, userId), isNull(J.openedAt)));
}

// ------------------------------------------------------------------ agreement

/** The unsigned text for this person as it stands now. */
export const kycData = (k: { dataEnc: string | null } | null | undefined) => (k?.dataEnc ? decryptJson<KycData>(k.dataEnc) : null);
export async function draftAgreement(userId: string, who: { parentName?: string; address?: string } = {}) {
  const c = await staffCard(userId);
  if (!c?.terms || !c.joining) return null;
  const name = plainEnglish(c.user.name) || "[name]";
  return { text: joiningAgreement({ name, parentName: who.parentName ?? "", address: who.address ?? "" }, c.employee.employeeCode, c.terms, dayText(istToday())), termsSha256: c.joining.termsSha256, name, version: DIRECT_AGREEMENT_VERSION, parentName: kycData(c.kyc)?.parentName ?? "", address: kycData(c.kyc)?.address ?? "" };
}

export type SignInput = { typedName?: unknown; parentName?: unknown; address?: unknown; agree?: unknown; readToEnd?: unknown; termsSha256?: unknown; version?: unknown };
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export async function signStaffAgreement(userId: string, i: SignInput, meta: { ip: string; ua: string }): Promise<{ id: string; number: string }> {
  const parentName = plainEnglish(i.parentName), address = plainEnglish(i.address), typed = plainEnglish(i.typedName);
  if (i.version !== DIRECT_AGREEMENT_VERSION) throw new JoiningError("The agreement was updated. Please reload the page and read it again.");
  if (i.readToEnd !== true) throw new JoiningError("Please scroll and read the agreement to the end first.");
  if (parentName === null || address === null) throw new JoiningError("Please use English letters only.");
  if (parentName.length < 2 || parentName.length > 120) throw new JoiningError("Enter your father's, mother's or spouse's name.");
  if (address.length < 10 || address.length > 300) throw new JoiningError("Enter your full address with PIN code.");
  if (i.agree !== true) throw new JoiningError("Please tick the box to accept the agreement.");
  const db = await getDb();
  const signedAt = new Date(), id = newId("sag"), device = meta.ua.slice(0, 300) || "Not given";
  const out = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const [j] = await tx.select().from(J).where(eq(J.userId, userId)).for("update");
    const [u] = await tx.select().from(U).where(and(eq(U.id, userId), eq(U.kind, "staff"), eq(U.active, true)));
    if (!j || !u) throw new JoiningError("There is no agreement waiting for you.");
    if (j.signedAt && j.agreementId) { const [a] = await tx.select(brief).from(A).where(eq(A.id, j.agreementId)); return { id: a.id, number: a.number, user: u, again: true }; } // pressed twice
    if (j.kycRequired) {
      const [k] = await tx.select({ status: schema.staffKyc.status }).from(schema.staffKyc).where(eq(schema.staffKyc.userId, userId));
      if (!k || !["submitted", "approved"].includes(k.status)) throw new JoiningError("Please fill in your KYC form first.");
    }
    if (i.termsSha256 !== j.termsSha256) throw new JoiningError("Your terms were changed just now. Please reload the page and read them again.");
    const name = plainEnglish(u.name);
    if (!name) throw new JoiningError("Your name is not saved in English letters. Please ask the owner to correct it.");
    if (!typed || norm(typed) !== norm(name)) throw new JoiningError(`Type your full name exactly as written here: ${name}`);
    const terms = readTerms(j.termsEnc), emp = await employeeOf(tx, u);
    const text = joiningAgreement({ name, parentName, address }, emp.employeeCode, terms, dayText(istToday(signedAt))), textSha256 = hash(text);
    const number = `VS-STAFF-${istToday(signedAt).slice(0, 4)}-${String(await nextCounter(tx, "staff_agreement")).padStart(4, "0")}`;
    const pdf = await staffAgreementPdf(text, { number, signedAt, name, employeeCode: emp.employeeCode, login: u.email ?? "", mobile: u.mobile ?? "", ip: meta.ip, device, textSha256 });
    const [before] = await tx.select({ id: A.id }).from(A).where(eq(A.userId, userId)).limit(1);
    await tx.insert(A).values({ id, number, userId, employeeCode: emp.employeeCode, version: DIRECT_AGREEMENT_VERSION, termsEnc: j.termsEnc, textEnc: encrypt(text), textSha256, pdfEnc: encrypt(pdf.toString("base64")), pdfSha256: hash(pdf), signedName: name, signedAt, ip: meta.ip, userAgent: device });
    await tx.update(J).set({ signedAt, agreementId: id, mustSign: false, attendanceFrom: j.attendanceFrom ?? attendanceStart(terms, signedAt), updatedAt: signedAt }).where(eq(J.userId, userId));
    await tx.update(E).set({ jobTitle: terms.jobTitle, employmentType: terms.employmentType, startDate: startOf(terms), updatedAt: signedAt }).where(eq(E.id, emp.id));
    await applyRep(tx, userId, terms);
    // the signed salary is the salary on record for the team portal's payroll; new terms count from the day they are signed
    const [pay] = await tx.select().from(schema.employeeCompensation).where(eq(schema.employeeCompensation.employeeId, emp.id)).orderBy(desc(schema.employeeCompensation.effectiveFrom)).limit(1);
    if (terms.salary && (!pay || Number(decryptJson<number>(pay.annualCtcPaiseEnc)) !== terms.salary * 1200)) {
      await tx.insert(schema.employeeCompensation).values({ id: newId("cmp"), employeeId: emp.id, effectiveFrom: before || pay ? signedAt : startOf(terms), payEnc: encryptJson({ monthlyPaise: terms.salary * 100, source: "staff_agreement" }), annualCtcPaiseEnc: encryptJson(terms.salary * 1200), createdBy: j.createdBy });
    }
    await tx.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "staff_joining", title: `${name} (${emp.employeeCode}) signed the staff agreement`.slice(0, 200), href: `/admin/staff/${userId}/`, perm: "staff.manage" });
    return { id, number, user: u, again: false };
  });
  if (!out.again) {
    await audit({ actorUserId: userId, actorKind: "staff", action: "staff.agreement_signed", targetType: "staff_agreement", targetId: out.id, details: { number: out.number } });
    await mailSignedCopy(out.user, out.id); // a failed mail never undoes the signature: the copy stays on their page
  }
  return { id: out.id, number: out.number };
}

/** The stored PDF, checked against its hash. `userId` limits it to that person's own copies. */
export async function staffAgreementFile(id: string, userId?: string): Promise<{ number: string; pdf: Buffer } | null> {
  const db = await getDb();
  const [r] = await db.select({ number: A.number, enc: A.pdfEnc, sha: A.pdfSha256 }).from(A).where(userId ? and(eq(A.id, id), eq(A.userId, userId)) : eq(A.id, id));
  if (!r) return null;
  const pdf = Buffer.from(decrypt(r.enc), "base64");
  if (hash(pdf) !== r.sha) throw new Error(`Staff agreement ${r.number}: the stored PDF does not match its hash`);
  return { number: r.number, pdf };
}

/** For the reminder strip in Admin: people already working whose agreement waits for them. */
export async function agreementWaiting(userId: string): Promise<boolean> {
  const db = await getDb();
  const [j] = await db.select({ s: J.signedAt, m: J.mailStatus }).from(J).where(eq(J.userId, userId));
  return !!j && !j.s && j.m === "sent";
}
