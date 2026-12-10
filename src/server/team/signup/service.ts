import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { issueOtp, verifyOtp } from "@/server/otp";
import { decrypt, decryptJson, encrypt, encryptJson, sha256 } from "@/server/security/crypto";
import { rateLimit } from "@/server/security/rate-limit";
import { newId, randomToken } from "@/server/util/ids";
import { AGREEMENT_DEFAULTS, AGREEMENT_VERSION, type AgreementTerms, agreementText } from "@/lib/team/staff-agreement";
import { teamAudit } from "../audit";
import { authorize, logSensitiveView, requireStepUp, type TeamContext } from "../authz";
import { type Tx } from "../events";
import { issueFileLink, saveTeamFile } from "../files";
import { appUrl, fmtDate, nextCounter, superAdminIds, tellStaff } from "../hiring/core";
import { renderLetterPdf } from "../hiring/offer-pdf";
import { COMPANY_NAME, notify } from "../notifications";
import { teamSetting } from "../settings";
import { isDay, istAt, istDay, WorkError } from "../work/core";

/**
 * Staff sign-up by link. The owner (or the HR Manager) sends a link; the new person verifies their mobile with an OTP,
 * fills in their details, uploads their documents, signs the staff agreement and submits. Only the Super Admin can
 * approve: on approval the staff login, the employee record, the role and the salary on record are created together.
 * Everything typed is stored encrypted. Only the last four digits of the Aadhaar number are ever stored.
 */
export type SignupRow = typeof schema.staffSignups.$inferSelect;
export const LINK_DAYS = 14;
export const SECTIONS = ["basic", "personal", "address", "ids", "education", "experience", "bank"] as const;
export type Section = (typeof SECTIONS)[number];
export const SECTION_LABEL: Record<Section, string> = { basic: "Basic details", personal: "Personal details", address: "Address", ids: "Identity (KYC)", education: "Qualification", experience: "Experience", bank: "Bank account" };

export const DOCS = [
  { key: "photo", label: "Your photo", hint: "A clear passport-size photo of your face.", required: true },
  { key: "aadhaar", label: "Aadhaar card", hint: "A masked Aadhaar (first 8 digits hidden) is accepted and preferred. You may give Voter ID, passport or driving licence instead.", required: true },
  { key: "pan", label: "PAN card", hint: "Needed for salary and tax.", required: true },
  { key: "age_proof", label: "Proof of age", hint: "Birth certificate, school leaving certificate, 10th marksheet or passport.", required: true },
  { key: "address_proof", label: "Proof of address", hint: "Electricity bill, rent agreement, bank passbook or any government ID with your present address.", required: true },
  { key: "qualification", label: "Highest qualification certificate", hint: "The marksheet or certificate of your highest qualification.", required: true },
  { key: "resume", label: "Biodata / CV", hint: "PDF or a clear photo.", required: true },
  { key: "experience_letter", label: "Experience or relieving letter", hint: "From your last job, if you have one.", required: false },
  { key: "bank_proof", label: "Cancelled cheque or passbook first page", hint: "So that your salary reaches the right account.", required: false },
] as const;
export type DocKey = (typeof DOCS)[number]["key"];
const DOC_KEYS = DOCS.map((d) => d.key) as readonly string[];

const t = (max: number, msg: string) => z.string().trim().min(1, msg).max(max);
const opt = (max: number) => z.string().trim().max(max).optional().default("");
const mobileRx = /^[6-9]\d{9}$/;
const adult = (day: string) => { const d = istAt(day), n = new Date(); const age = n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0); return age; };

const SCHEMAS = {
  basic: z.object({
    fullName: t(120, "Enter your full name as on your ID."), email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(160),
    dob: z.string().refine(isDay, "Choose your date of birth.").refine((d) => !isDay(d) || adult(d) >= 18, "You must be at least 18 years old to join.").refine((d) => !isDay(d) || adult(d) <= 80, "Check the year of birth."),
    gender: z.enum(["female", "male", "other", "prefer_not_to_say"], { message: "Choose one." }), altMobile: z.string().trim().refine((v) => !v || mobileRx.test(v), "Enter a 10-digit mobile number.").optional().default(""),
  }),
  personal: z.object({
    parentName: t(120, "Enter your father's, mother's or spouse's name."), maritalStatus: z.enum(["single", "married", "other"], { message: "Choose one." }), bloodGroup: opt(5), nationality: t(40, "Enter your nationality."),
    emergencyName: t(120, "Enter a person we can call in an emergency."), emergencyRelation: t(40, "How is this person related to you?"), emergencyMobile: z.string().trim().regex(mobileRx, "Enter the emergency contact's 10-digit mobile number."),
  }),
  address: z.object({
    line1: t(160, "Enter your house / flat and street."), line2: opt(160), city: t(60, "Enter your city or village."), state: t(60, "Enter your state."), pincode: z.string().trim().regex(/^[1-9]\d{5}$/, "Enter a 6-digit PIN code."),
    sameAsPresent: z.string().optional().default(""), pLine1: opt(160), pLine2: opt(160), pCity: opt(60), pState: opt(60), pPincode: z.string().trim().refine((v) => !v || /^[1-9]\d{5}$/.test(v), "Enter a 6-digit PIN code.").optional().default(""),
  }).refine((a) => a.sameAsPresent === "yes" || (a.pLine1 && a.pCity && a.pState && a.pPincode), "Enter your permanent address, or tick that it is the same."),
  ids: z.object({
    pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, "Enter the 10-character PAN, for example ABCDE1234F."),
    aadhaarLast4: z.string().trim().regex(/^\d{4}$/, "Enter only the LAST 4 digits of your Aadhaar. Never the full number."),
    ageProofType: z.enum(["birth_certificate", "school_leaving", "marksheet_10", "passport", "other"], { message: "Choose the proof of age you will upload." }), uan: z.string().trim().refine((v) => !v || /^\d{12}$/.test(v), "A PF UAN has 12 digits.").optional().default(""),
  }),
  education: z.object({ highest: t(80, "Enter your highest qualification."), institution: t(120, "Enter the school, college or board."), year: z.string().trim().regex(/^(19|20)\d{2}$/, "Enter the year you passed, for example 2019."), other: opt(400), skills: opt(400), languages: opt(160) }),
  experience: z.object({
    fresher: z.string().optional().default(""), totalYears: opt(10), lastEmployer: opt(120), lastTitle: opt(80), lastFrom: opt(20), lastTo: opt(20), lastSalary: opt(20), reasonLeft: opt(300), refName: opt(120), refMobile: z.string().trim().refine((v) => !v || mobileRx.test(v), "Enter the reference's 10-digit mobile number.").optional().default(""),
  }).refine((e) => e.fresher === "yes" || (e.lastEmployer && e.lastTitle && e.totalYears), "Tell us your last employer, your role there and your total years of work, or tick that this is your first job."),
  bank: z.object({ holder: t(120, "Enter the name on the bank account."), account: z.string().trim().regex(/^\d{9,18}$/, "Enter the account number (9 to 18 digits)."), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter the 11-character IFSC, for example SBIN0001234."), bankName: t(80, "Enter the bank's name.") }),
} satisfies Record<Section, z.ZodTypeAny>;
export type SignupData = { [K in Section]?: z.infer<(typeof SCHEMAS)[K]> };

const hashToken = (token: string) => sha256(`staff-signup:${token}`);
const readData = (r: SignupRow): SignupData => (r.dataEnc ? decryptJson<SignupData>(r.dataEnc) : {});
const done = (r: SignupRow) => (Array.isArray(r.sectionsDone) ? (r.sectionsDone as string[]) : []);
const OPEN = ["invited", "draft", "needs_changes"];
export const agreementTerms = async (): Promise<AgreementTerms> => ({ ...AGREEMENT_DEFAULTS, ...(await teamSetting<Partial<AgreementTerms>>("team_staff_agreement", {})) });

// ------------------------------------------------------------------ the owner sends a link

export async function createSignupLink(ctx: TeamContext, a: { name: string; email?: string; mobile?: string; departmentId?: string; jobTitle?: string; employmentType?: string }): Promise<{ id: string; ref: string; link: string }> {
  authorize(ctx, "staff_signup", "create");
  const name = a.name.trim().slice(0, 120);
  if (name.length < 2) throw new WorkError("Enter the person's name.");
  const email = (a.email ?? "").trim().toLowerCase(), mobile = (a.mobile ?? "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  if (email && !z.string().email().safeParse(email).success) throw new WorkError("Enter a valid email address, or leave it empty.");
  if (mobile && !mobileRx.test(mobile)) throw new WorkError("Enter a 10-digit mobile number, or leave it empty.");
  const db = await getDb();
  if (a.departmentId) { const [d] = await db.select({ id: schema.departments.id }).from(schema.departments).where(eq(schema.departments.id, a.departmentId)); if (!d) throw new WorkError("Choose a department from the list."); }
  const type = ["permanent", "contract", "intern", "part_time"].includes(a.employmentType ?? "") ? a.employmentType! : "permanent";
  const token = randomToken(32), id = newId("ssu");
  const expiresAt = new Date(Date.now() + LINK_DAYS * 86_400_000);
  const ref = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const r = `VS-JOIN-${String(await nextCounter(tx, "staff_signup")).padStart(4, "0")}`;
    await tx.insert(schema.staffSignups).values({ id, ref: r, tokenHash: hashToken(token), tokenEnc: encrypt(token), invitedBy: ctx.userId, departmentId: a.departmentId || null, jobTitle: (a.jobTitle ?? "").trim().slice(0, 80), employmentType: type, expiresAt, name, email: email || null, mobile: mobile || null });
    await teamAudit({ actorUserId: ctx.userId, action: "staff_signup.link_created", targetType: "staff_signup", targetId: id, details: { ref: r, hasEmail: !!email, hasMobile: !!mobile } }, tx);
    return r;
  });
  const link = `${appUrl()}/join/${token}/`;
  if (email) await notify({ eventKey: `staff_signup.invited:${id}`, templateKey: "staff_join_invite", channels: ["email"], direct: true, to: { name, email }, vars: { portal_link: link, due_date: fmtDate(expiresAt) }, record: { type: "staff_signup", id } });
  return { id, ref, link };
}

/** A fresh link for the same form (the old link stops working). Used when the link was lost or has expired. */
export async function renewSignupLink(ctx: TeamContext, id: string): Promise<string> {
  authorize(ctx, "staff_signup", "create");
  const db = await getDb();
  const [r] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, id));
  if (!r) throw new WorkError("Not found.", "not_found");
  if (!OPEN.includes(r.status)) throw new WorkError("This form is already submitted or closed. A new link is not needed.");
  const token = randomToken(32);
  await db.update(schema.staffSignups).set({ tokenHash: hashToken(token), tokenEnc: encrypt(token), expiresAt: new Date(Date.now() + LINK_DAYS * 86_400_000), updatedAt: new Date() }).where(eq(schema.staffSignups.id, id));
  await teamAudit({ actorUserId: ctx.userId, action: "staff_signup.link_renewed", targetType: "staff_signup", targetId: id });
  const link = `${appUrl()}/join/${token}/`;
  if (r.email) await notify({ eventKey: `staff_signup.invited:${id}:${Date.now()}`, templateKey: "staff_join_invite", channels: ["email"], direct: true, to: { name: r.name, email: r.email }, vars: { portal_link: link, due_date: fmtDate(new Date(Date.now() + LINK_DAYS * 86_400_000)) }, record: { type: "staff_signup", id } });
  return link;
}

/**
 * "Send the link by email": saves the address and emails the person's current link (the same one as before, so earlier
 * emails keep working). Only an expired link, or one made before links were kept, is replaced. Says whether it went out.
 */
export async function emailSignupLink(ctx: TeamContext, id: string, emailRaw: string): Promise<{ link: string; email: string; delivered: string; error: string | null; sameLink: boolean }> {
  authorize(ctx, "staff_signup", "create");
  const email = emailRaw.trim().toLowerCase();
  if (!z.string().email().safeParse(email).success) throw new WorkError("Enter a valid email address.");
  const db = await getDb();
  const [r] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, id));
  if (!r) throw new WorkError("Not found.", "not_found");
  if (!OPEN.includes(r.status)) throw new WorkError("This form is already submitted or closed, so the link cannot be sent again.");
  await db.update(schema.staffSignups).set({ email, updatedAt: new Date() }).where(eq(schema.staffSignups.id, id));
  let link: string;
  if (currentLink(r) && r.expiresAt > new Date()) {
    // same link as before, so every earlier email keeps working
    link = currentLink(r)!;
    await notify({ eventKey: `staff_signup.invited:${id}:${Date.now()}`, templateKey: "staff_join_invite", channels: ["email"], direct: true, to: { name: r.name, email }, vars: { portal_link: link, due_date: fmtDate(r.expiresAt) }, record: { type: "staff_signup", id } });
  } else {
    link = await renewSignupLink(ctx, id);
  }
  const [n] = await db.select({ status: schema.teamNotifications.status, lastError: schema.teamNotifications.lastError }).from(schema.teamNotifications)
    .where(and(eq(schema.teamNotifications.recordId, id), eq(schema.teamNotifications.templateKey, "staff_join_invite"))).orderBy(desc(schema.teamNotifications.createdAt)).limit(1);
  await teamAudit({ actorUserId: ctx.userId, action: "staff_signup.link_emailed", targetType: "staff_signup", targetId: id, details: { status: n?.status ?? "none" } });
  return { link, email, delivered: n?.status ?? "queued", error: n?.lastError ?? null, sameLink: link === currentLink(r) };
}

/** The emails this sign-up has sent so far, newest first, for the staff page. */
export async function signupEmails(ctx: TeamContext, id: string) {
  authorize(ctx, "staff_signup", "view");
  const db = await getDb();
  return db.select({ id: schema.teamNotifications.id, subject: schema.teamNotifications.subject, to: schema.teamNotifications.recipientMasked, status: schema.teamNotifications.status, at: schema.teamNotifications.createdAt, error: schema.teamNotifications.lastError })
    .from(schema.teamNotifications)
    .where(and(eq(schema.teamNotifications.recordType, "staff_signup"), eq(schema.teamNotifications.recordId, id), eq(schema.teamNotifications.channel, "email")))
    .orderBy(desc(schema.teamNotifications.createdAt)).limit(30);
}

export async function cancelSignup(ctx: TeamContext, id: string, reason: string) {
  authorize(ctx, "staff_signup", "create");
  if (reason.trim().length < 5) throw new WorkError("Write a short reason.");
  const db = await getDb();
  const [r] = await db.update(schema.staffSignups).set({ status: "cancelled", reviewNote: reason.trim().slice(0, 500), reviewedBy: ctx.userId, reviewedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(schema.staffSignups.id, id), inArray(schema.staffSignups.status, OPEN))).returning();
  if (!r) throw new WorkError("Only a form that is not yet submitted can be cancelled.");
  await teamAudit({ actorUserId: ctx.userId, action: "staff_signup.cancelled", targetType: "staff_signup", targetId: id, reason });
}

// ------------------------------------------------------------------ the person fills in the form (by link, no login)

export async function signupByToken(token: string): Promise<SignupRow | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const db = await getDb();
  const [r] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.tokenHash, hashToken(token)));
  return r ?? null;
}
async function editable(token: string): Promise<SignupRow> {
  const r = await signupByToken(token);
  if (!r) throw new WorkError("This link is not valid. Ask the person who sent it for a new one.", "not_found");
  if (!OPEN.includes(r.status)) throw new WorkError("This form has already been submitted. It cannot be changed now.");
  if (r.expiresAt < new Date()) throw new WorkError("This link has expired. Ask the person who sent it for a new one.");
  return r;
}
const verified = (r: SignupRow) => { if (!r.mobileVerifiedAt || !r.mobile) throw new WorkError("First confirm your mobile number with the OTP."); };

/** What the form may show back to the person: their own answers, with the sensitive numbers masked. */
export function signupView(r: SignupRow) {
  const d = readData(r);
  const mask = (v?: string) => (v ? `${"•".repeat(Math.max(0, v.length - 4))}${v.slice(-4)}` : "");
  return { data: { ...d, ids: d.ids ? { ...d.ids, pan: "", panMasked: mask(d.ids.pan) } : undefined, bank: d.bank ? { ...d.bank, account: "", accountMasked: mask(d.bank.account) } : undefined }, done: done(r) };
}

export async function signupDocs(signupId: string) {
  const db = await getDb();
  const rows = await db.select({ id: schema.teamFiles.id, kind: schema.teamFiles.kind, fileName: schema.teamFiles.fileName, sizeBytes: schema.teamFiles.sizeBytes, createdAt: schema.teamFiles.createdAt }).from(schema.teamFiles)
    .where(and(eq(schema.teamFiles.ownerType, "staff_signup"), eq(schema.teamFiles.ownerId, signupId), isNull(schema.teamFiles.deletedAt))).orderBy(desc(schema.teamFiles.createdAt));
  return rows;
}
const missingDocs = (docs: Array<{ kind: string }>) => DOCS.filter((d) => d.required && !docs.some((x) => x.kind === d.key));

/** Step 1a: send the OTP. With Firebase (the site's "Login with Mobile OTP" service) the browser sends the SMS itself. */
export async function startMobileCheck(token: string, mobileRaw: string, ip: string): Promise<{ mode: "firebase" | "code"; mobile: string; devCode: string | null }> {
  const r = await editable(token);
  const mobile = mobileRaw.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  if (!mobileRx.test(mobile)) throw new WorkError("Enter your 10-digit mobile number.");
  const db = await getDb();
  const [taken] = await db.select({ id: schema.staffSignups.id }).from(schema.staffSignups).where(and(eq(schema.staffSignups.mobile, mobile), inArray(schema.staffSignups.status, ["submitted", "approved"]), sql`${schema.staffSignups.id} <> ${r.id}`));
  if (taken) throw new WorkError("A joining form with this mobile number is already submitted.", "duplicate");
  if (r.mobile !== mobile || r.mobileVerifiedAt) await db.update(schema.staffSignups).set({ mobile, mobileVerifiedAt: null, mobileVerifyMethod: null, updatedAt: new Date() }).where(eq(schema.staffSignups.id, r.id));
  const { firebasePhoneConfig } = await import("@/server/auth/firebase-phone");
  if (await firebasePhoneConfig()) return { mode: "firebase", mobile, devCode: null };
  for (const key of [`staffjoin:otp:${mobile}`, `staffjoin:otp:ip:${ip}`]) if (!(await rateLimit(key, 5, 3600)).ok) throw new WorkError("Too many OTP requests. Please try again in an hour.");
  const o = await issueOtp(mobile, `staff_join:${r.id}`);
  if (!o.sent) throw new WorkError("Mobile OTP is not switched on for this site yet. Please tell the person who sent you this link.");
  return { mode: "code", mobile, devCode: o.devCode };
}

/** Step 1b: check the OTP (a 6-digit code, or the token the browser got from Firebase after its SMS check). */
export async function finishMobileCheck(token: string, proof: { code?: string; idToken?: string }): Promise<void> {
  const r = await editable(token);
  if (!r.mobile) throw new WorkError("Enter your mobile number first.");
  let method: string;
  if (proof.idToken) {
    const { firebasePhoneConfig, verifyFirebasePhoneToken, PhoneTokenError } = await import("@/server/auth/firebase-phone");
    const cfg = await firebasePhoneConfig();
    if (!cfg) throw new WorkError("Mobile OTP is switched off. Request a new code.");
    try { const v = await verifyFirebasePhoneToken(proof.idToken, cfg.projectId); if (v.mobile !== r.mobile) throw new WorkError("The OTP was for a different mobile number. Please try again."); }
    catch (e) { if (e instanceof WorkError) throw e; if (e instanceof PhoneTokenError) throw new WorkError("The OTP could not be confirmed. Please request a new one."); throw e; }
    method = "firebase_sms";
  } else {
    if (!/^\d{6}$/.test(proof.code ?? "")) throw new WorkError("Enter the 6-digit code.");
    const v = await verifyOtp(r.mobile, `staff_join:${r.id}`, proof.code!);
    if (!v.ok) throw new WorkError(v.message);
    method = "otp_code";
  }
  const db = await getDb();
  await db.update(schema.staffSignups).set({ mobileVerifiedAt: new Date(), mobileVerifyMethod: method, status: r.status === "invited" ? "draft" : r.status, updatedAt: new Date() }).where(eq(schema.staffSignups.id, r.id));
  await teamAudit({ actorUserId: null, actorKind: "candidate", action: "staff_signup.mobile_verified", targetType: "staff_signup", targetId: r.id, details: { method } });
}

/** Save one part of the form. A part that was already signed for is re-opened: the agreement must be signed again after any change. */
export async function saveSection(token: string, section: string, input: Record<string, string>): Promise<void> {
  const r = await editable(token);
  verified(r);
  if (!(SECTIONS as readonly string[]).includes(section)) throw new WorkError("Unknown part of the form.");
  const s = section as Section;
  const parsed = SCHEMAS[s].safeParse(input);
  if (!parsed.success) throw new WorkError(parsed.error.issues[0]?.message ?? "Please check the form.");
  const data = readData(r) as Record<string, unknown>;
  const val = parsed.data as Record<string, unknown>;
  // sensitive numbers left empty on a later edit keep the value typed before
  if (s === "basic") { const db0 = await getDb(); const email = String(val.email); const [dup] = await db0.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.email, email))); if (dup) throw new WorkError("A staff login with this email already exists. Use another email, or tell the person who sent you this link."); }
  data[s] = val;
  const db = await getDb();
  const patch: Partial<SignupRow> = { dataEnc: encryptJson(data), sectionsDone: [...new Set([...done(r), s])], updatedAt: new Date(), status: r.status === "invited" ? "draft" : r.status, signedAt: null, signedName: null, agreementSha256: null, agreementVersion: null, agreementFileId: null };
  if (s === "basic") { patch.name = String(val.fullName); patch.email = String(val.email); }
  await db.update(schema.staffSignups).set(patch).where(eq(schema.staffSignups.id, r.id));
}

export async function uploadSignupDoc(token: string, kind: string, file: File): Promise<void> {
  const r = await editable(token);
  verified(r);
  if (!DOC_KEYS.includes(kind)) throw new WorkError("Unknown document.");
  if (!file || !file.size) throw new WorkError("Choose a file first.");
  if (file.size > 5 * 1024 * 1024) throw new WorkError("The file is larger than 5 MB. Please upload a smaller one.");
  if (!(await rateLimit(`staffjoin:up:${r.id}`, 60, 3600)).ok) throw new WorkError("Too many uploads. Please try again later.");
  const db = await getDb();
  const saved = await saveTeamFile({ ownerType: "staff_signup", ownerId: r.id, kind: `join_${kind}`, sensitivity: "kyc", file, uploadedBy: null });
  // one current file per document: the earlier upload of the same kind is retired
  await db.update(schema.teamFiles).set({ deletedAt: new Date() }).where(and(eq(schema.teamFiles.ownerType, "staff_signup"), eq(schema.teamFiles.ownerId, r.id), eq(schema.teamFiles.kind, `join_${kind}`), isNull(schema.teamFiles.deletedAt), sql`${schema.teamFiles.id} <> ${saved.id}`));
  await db.update(schema.staffSignups).set({ updatedAt: new Date() }).where(eq(schema.staffSignups.id, r.id));
}
const docKind = (k: string) => k.replace(/^join_/, "");

/** What is still missing before the agreement can be signed. Empty = ready. */
export async function signupGaps(r: SignupRow): Promise<string[]> {
  const gaps: string[] = [];
  if (!r.mobileVerifiedAt) gaps.push("Confirm your mobile number with the OTP");
  for (const s of SECTIONS) if (!done(r).includes(s)) gaps.push(`Fill in: ${SECTION_LABEL[s]}`);
  const docs = (await signupDocs(r.id)).map((d) => ({ kind: docKind(d.kind) }));
  for (const d of missingDocs(docs)) gaps.push(`Upload: ${d.label}`);
  return gaps;
}

/** The exact agreement text for this person (their name, parent's name and address filled in). */
export async function agreementFor(r: SignupRow): Promise<{ text: string; sha256: string; version: number }> {
  const d = readData(r), a = d.address;
  const db = await getDb();
  const [dep] = r.departmentId ? await db.select({ name: schema.departments.name }).from(schema.departments).where(eq(schema.departments.id, r.departmentId)) : [];
  const text = agreementText({ company: COMPANY_NAME, name: d.basic?.fullName ?? r.name, parentName: d.personal?.parentName ?? "", address: a ? [a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).join(", ") : "", jobTitle: r.jobTitle, department: dep?.name ?? "", today: fmtDate(r.signedAt ?? new Date()) }, await agreementTerms());
  return { text, sha256: createHash("sha256").update(text).digest("hex"), version: AGREEMENT_VERSION };
}

export async function signAgreement(token: string, a: { typedName: string; agree: boolean; truth: boolean; ip: string; ua: string }): Promise<void> {
  const r = await editable(token);
  const gaps = await signupGaps(r);
  if (gaps.length) throw new WorkError(`Before signing, please finish: ${gaps.slice(0, 3).join("; ")}${gaps.length > 3 ? "…" : ""}.`, "prerequisite");
  if (!a.agree || !a.truth) throw new WorkError("Tick both boxes to sign.");
  const full = readData(r).basic?.fullName ?? "";
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  if (!a.typedName.trim() || norm(a.typedName) !== norm(full)) throw new WorkError(`Type your full name exactly as you entered it: ${full}`);
  const signedAt = new Date();
  const ag = await agreementFor({ ...r, signedAt });
  const footer = `Signed electronically by ${full} · mobile ${r.mobile} verified by OTP on ${fmtDate(r.mobileVerifiedAt)} · signed ${signedAt.toISOString()} · network address ${a.ip} · text fingerprint (SHA-256) ${ag.sha256}`;
  const pdf = await renderLetterPdf({ title: `Staff Agreement — ${full} (${r.ref})`, body: ag.text, footer });
  const f = await saveTeamFile({ ownerType: "staff_signup", ownerId: r.id, kind: "join_signed_agreement", sensitivity: "private", file: { name: `staff-agreement-${r.ref}.pdf`, buffer: pdf }, uploadedBy: null });
  const db = await getDb();
  await db.update(schema.staffSignups).set({ agreementVersion: ag.version, agreementSha256: ag.sha256, agreementFileId: f.id, signedName: full, signedAt, signedIp: a.ip.slice(0, 60), signedUa: a.ua.slice(0, 200), updatedAt: new Date() }).where(eq(schema.staffSignups.id, r.id));
  await teamAudit({ actorUserId: null, actorKind: "candidate", action: "staff_signup.agreement_signed", targetType: "staff_signup", targetId: r.id, details: { version: ag.version, sha256: ag.sha256 } });
}

export async function submitSignup(token: string): Promise<{ ref: string }> {
  const r = await editable(token);
  const gaps = await signupGaps(r);
  if (gaps.length) throw new WorkError(`Please finish: ${gaps.slice(0, 3).join("; ")}.`, "prerequisite");
  if (!r.signedAt || !r.agreementSha256) throw new WorkError("Sign the staff agreement before you submit.", "prerequisite");
  const db = await getDb();
  const [u] = await db.update(schema.staffSignups).set({ status: "submitted", submittedAt: new Date(), reviewNote: null, updatedAt: new Date() }).where(and(eq(schema.staffSignups.id, r.id), inArray(schema.staffSignups.status, OPEN))).returning();
  if (!u) throw new WorkError("This form has already been submitted.");
  await teamAudit({ actorUserId: null, actorKind: "candidate", action: "staff_signup.submitted", targetType: "staff_signup", targetId: r.id });
  // the person: "sent for approval"; the owner: a task-like notice with a link to the review page
  await notify({ eventKey: `staff_signup.submitted:${r.id}:${+u.submittedAt!}`, templateKey: "staff_join_submitted", channels: ["email"], direct: true, to: { name: r.name, email: r.email, mobile: r.mobile }, vars: { reference_id: r.ref, portal_link: `${appUrl()}/join/${token}/` }, record: { type: "staff_signup", id: r.id } });
  await tellStaff([...(await superAdminIds()), r.invitedBy], `staff_signup.submitted:${r.id}:${+u.submittedAt!}`, { title: `Joining form to approve: ${r.name} (${r.ref})`, link: `/team/joiners/${r.id}/`, record: { type: "staff_signup", id: r.id } });
  return { ref: r.ref };
}

// ------------------------------------------------------------------ the owner reviews

export async function listSignups(ctx: TeamContext) {
  authorize(ctx, "staff_signup", "view");
  const db = await getDb();
  const rows = await db.select({ s: schema.staffSignups, dep: schema.departments.name }).from(schema.staffSignups).leftJoin(schema.departments, eq(schema.departments.id, schema.staffSignups.departmentId)).orderBy(desc(schema.staffSignups.updatedAt)).limit(300);
  return rows.map(({ s, dep }) => ({ id: s.id, ref: s.ref, name: s.name, status: s.status, department: dep, jobTitle: s.jobTitle, mobile: s.mobile, mobileVerified: !!s.mobileVerifiedAt, email: s.email, submittedAt: s.submittedAt, expiresAt: s.expiresAt, updatedAt: s.updatedAt, sections: done(s).length, signed: !!s.signedAt }));
}

export interface ApprovedTerms { monthlyRupees: number; startDay: string; daysPerMonth: number; weeklyOff: string; timeFrom: string; timeTo: string; jobTitle: string; note: string }

/** The full form for review. Bank and identity numbers stay masked unless the viewer has just passed the second step. */
export async function signupDetail(ctx: TeamContext, id: string) {
  authorize(ctx, "staff_signup", "view");
  const db = await getDb();
  const [r] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, id));
  if (!r) return null;
  const d = readData(r);
  const mask = (v?: string) => (v ? `${"•".repeat(Math.max(0, v.length - 4))}${v.slice(-4)}` : "");
  const full = ctx.isSuperAdmin;
  if (full && (d.ids || d.bank)) await logSensitiveView(ctx, "kyc_documents", "staff_signup", r.id).catch(() => undefined);
  const data: SignupData = { ...d, ids: d.ids ? { ...d.ids, pan: full ? d.ids.pan : mask(d.ids.pan) } : undefined, bank: d.bank ? (full ? d.bank : { ...d.bank, account: mask(d.bank.account) }) : undefined };
  const docs = (await signupDocs(r.id)).map((x) => ({ ...x, kind: docKind(x.kind) }));
  const [dep] = r.departmentId ? await db.select({ name: schema.departments.name }).from(schema.departments).where(eq(schema.departments.id, r.departmentId)) : [];
  const terms = r.termsEnc && full ? decryptJson<ApprovedTerms>(r.termsEnc) : null;
  const [emp] = r.employeeId ? await db.select({ code: schema.employees.employeeCode }).from(schema.employees).where(eq(schema.employees.id, r.employeeId)) : [];
  return { row: r, data, docs, department: dep?.name ?? null, gaps: await signupGaps(r), terms, employeeCode: emp?.code ?? null, agreement: r.signedAt ? await agreementFor(r) : null };
}

/** A 5-minute link to one uploaded document. Documents are KYC: Super Admin only, after the second step. */
export async function signupDocLink(ctx: TeamContext, signupId: string, fileId: string): Promise<string> {
  authorize(ctx, "staff_signup", "view");
  if (!ctx.isSuperAdmin) throw new WorkError("Only the Super Admin can open joining documents.");
  await requireStepUp(ctx);
  const db = await getDb();
  const [f] = await db.select().from(schema.teamFiles).where(and(eq(schema.teamFiles.id, fileId), eq(schema.teamFiles.ownerType, "staff_signup"), eq(schema.teamFiles.ownerId, signupId), isNull(schema.teamFiles.deletedAt)));
  if (!f) throw new WorkError("This file is no longer available.", "not_found");
  return issueFileLink({ fileId: f.id, viewerId: ctx.userId, viewerKind: "staff", purpose: `Joining form document: ${docKind(f.kind)}` });
}

/** The person's current link, if it was kept (links made before migration 0090 were not). */
export function currentLink(r: Pick<SignupRow, "tokenEnc">): string | null {
  if (!r.tokenEnc) return null;
  try { return `${appUrl()}/join/${decrypt(r.tokenEnc)}/`; } catch { return null; }
}

const linkFor = async (ctx: TeamContext, r: SignupRow) => {
  // the same link the person already has keeps working (earlier emails too); it just gets a fresh 14 days
  const kept = currentLink(r);
  if (kept) {
    await (await getDb()).update(schema.staffSignups).set({ expiresAt: new Date(Date.now() + LINK_DAYS * 86_400_000) }).where(eq(schema.staffSignups.id, r.id));
    return kept;
  }
  const token = randomToken(32);
  const db = await getDb();
  await db.update(schema.staffSignups).set({ tokenHash: hashToken(token), tokenEnc: encrypt(token), expiresAt: new Date(Date.now() + LINK_DAYS * 86_400_000) }).where(eq(schema.staffSignups.id, r.id));
  void ctx;
  return `${appUrl()}/join/${token}/`;
};

export async function askSignupChanges(ctx: TeamContext, id: string, note: string): Promise<string> {
  authorize(ctx, "staff_signup", "send");
  const reason = note.trim();
  if (reason.length < 10) throw new WorkError("Write what needs to be corrected (at least 10 characters). The person will read it.");
  const db = await getDb();
  const [r] = await db.update(schema.staffSignups).set({ status: "needs_changes", reviewNote: reason.slice(0, 1000), reviewedBy: ctx.userId, reviewedAt: new Date(), signedAt: null, signedName: null, agreementSha256: null, agreementVersion: null, agreementFileId: null, updatedAt: new Date() })
    .where(and(eq(schema.staffSignups.id, id), eq(schema.staffSignups.status, "submitted"))).returning();
  if (!r) throw new WorkError("Only a submitted form can be sent back.");
  const link = await linkFor(ctx, r);
  await teamAudit({ actorUserId: ctx.userId, action: "staff_signup.changes_requested", targetType: "staff_signup", targetId: id, reason });
  await notify({ eventKey: `staff_signup.changes:${id}:${+r.reviewedAt!}`, templateKey: "staff_join_changes", channels: ["email"], direct: true, to: { name: r.name, email: r.email }, vars: { reference_id: r.ref, correction_reason: reason, portal_link: link }, record: { type: "staff_signup", id } });
  return link;
}

export async function rejectSignup(ctx: TeamContext, id: string, note: string): Promise<void> {
  authorize(ctx, "staff_signup", "reject");
  if (!ctx.isSuperAdmin) throw new WorkError("Only the Super Admin can decline a joining form.");
  const reason = note.trim();
  if (reason.length < 10) throw new WorkError("Write the reason (at least 10 characters). It is kept on record.");
  const db = await getDb();
  const [r] = await db.update(schema.staffSignups).set({ status: "rejected", reviewNote: reason.slice(0, 1000), reviewedBy: ctx.userId, reviewedAt: new Date(), updatedAt: new Date() }).where(and(eq(schema.staffSignups.id, id), eq(schema.staffSignups.status, "submitted"))).returning();
  if (!r) throw new WorkError("Only a submitted form can be declined.");
  await teamAudit({ actorUserId: ctx.userId, action: "staff_signup.rejected", targetType: "staff_signup", targetId: id, reason });
  await notify({ eventKey: `staff_signup.rejected:${id}`, templateKey: "staff_join_rejected", channels: ["email"], direct: true, to: { name: r.name, email: r.email }, vars: { reference_id: r.ref, correction_reason: "" }, record: { type: "staff_signup", id } });
}

const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
const clock = (v: string) => { const [h, m] = v.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
export const WEEKLY_OFF = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Saturday and Sunday"];

/**
 * Approve: Super Admin only, with the second confirmation. Creates, together or not at all: the staff login (no /admin
 * role; the person sets their own password from an emailed link), the employee record (active), the Department Staff
 * role, and the salary on record (encrypted). Then emails the person their appointment terms.
 */
export async function approveSignup(ctx: TeamContext, id: string, a: { monthlyRupees: string; startDay: string; daysPerMonth: string; weeklyOff: string; timeFrom: string; timeTo: string; jobTitle: string; departmentId: string; managerUserId: string; note: string }): Promise<{ employeeCode: string; setupLink: string }> {
  authorize(ctx, "staff_signup", "approve");
  if (!ctx.isSuperAdmin) throw new WorkError("Only the Super Admin can approve a joining form.");
  const monthly = Number(String(a.monthlyRupees).replace(/[,\s₹]/g, ""));
  if (!isFinite(monthly) || monthly < 1000 || monthly > 5_000_000) throw new WorkError("Enter the monthly salary in rupees, for example 18000.");
  if (!isDay(a.startDay)) throw new WorkError("Choose the start date.");
  if (a.startDay < istDay(new Date(Date.now() - 400 * 86_400_000))) throw new WorkError("The start date cannot be more than a year back.");
  const days = Number(a.daysPerMonth);
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new WorkError("Enter the working days in a month (1 to 31), for example 26.");
  if (!hhmm.test(a.timeFrom) || !hhmm.test(a.timeTo) || a.timeFrom === a.timeTo) throw new WorkError("Choose the daily start and end time.");
  if (!WEEKLY_OFF.includes(a.weeklyOff)) throw new WorkError("Choose the weekly day off.");
  const jobTitle = a.jobTitle.trim().slice(0, 80);
  if (jobTitle.length < 2) throw new WorkError("Enter the role (job title).");
  const mins = ((+a.timeTo.slice(0, 2) * 60 + +a.timeTo.slice(3)) - (+a.timeFrom.slice(0, 2) * 60 + +a.timeFrom.slice(3)) + 1440) % 1440;
  if (mins > 12 * 60) throw new WorkError("The daily timing is longer than 12 hours. Please check it against the working-hours law for your establishment.");
  await requireStepUp(ctx);
  const db = await getDb();
  const [r] = await db.select().from(schema.staffSignups).where(eq(schema.staffSignups.id, id));
  if (!r) throw new WorkError("Not found.", "not_found");
  if (r.status !== "submitted") throw new WorkError(r.status === "approved" ? "This person is already approved." : "Only a submitted form can be approved.");
  if (!r.signedAt || !r.mobileVerifiedAt || !r.email) throw new WorkError("This form is not complete (mobile check, email or signed agreement is missing). Send it back for correction.");
  const [dep] = await db.select().from(schema.departments).where(eq(schema.departments.id, a.departmentId || r.departmentId || "none"));
  if (!dep) throw new WorkError("Choose the department.");
  if (a.managerUserId) { const [m] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, a.managerUserId), eq(schema.users.kind, "staff"))); if (!m) throw new WorkError("Choose the manager from the list."); }
  const terms: ApprovedTerms = { monthlyRupees: Math.round(monthly), startDay: a.startDay, daysPerMonth: days, weeklyOff: a.weeklyOff, timeFrom: a.timeFrom, timeTo: a.timeTo, jobTitle, note: a.note.trim().slice(0, 500) };
  const setupToken = randomToken(32);
  const startDate = istAt(a.startDay, 9);
  const out = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const [dupU] = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.email, r.email!)));
    if (dupU) throw new WorkError("A staff login with this email already exists. Send the form back and ask for another email.", "duplicate");
    const uid = newId("usr");
    const mobileFree = !(await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.mobile, r.mobile!)))).length;
    await tx.insert(schema.users).values({ id: uid, kind: "staff", name: r.name, email: r.email!, mobile: mobileFree ? r.mobile : null, staffRole: null, mustResetPassword: true });
    await tx.insert(schema.oneTimeTokens).values({ id: sha256(setupToken), userId: uid, purpose: "staff_invite", expiresAt: new Date(Date.now() + 72 * 3600_000) });
    const empId = newId("emp"), code = `VS-${String(await nextCounter(tx, "employee")).padStart(4, "0")}`;
    await tx.insert(schema.employees).values({ id: empId, employeeCode: code, userId: uid, departmentId: dep.id, managerUserId: a.managerUserId || null, jobTitle, employmentType: r.employmentType, status: "active", startDate, joinedAt: new Date(), source: "staff_signup", activatedBy: ctx.userId });
    const [role] = await tx.select().from(schema.teamRoles).where(eq(schema.teamRoles.key, "department_staff"));
    await tx.insert(schema.teamUserRoles).values({ id: newId("tur"), userId: uid, roleId: role.id, departmentId: dep.id, grantedBy: ctx.userId, reason: `Joined through sign-up link ${r.ref}` });
    const yearlyPaise = Math.round(monthly) * 12 * 100;
    await tx.insert(schema.employeeCompensation).values({ id: newId("cmp"), employeeId: empId, effectiveFrom: startDate, payEnc: encryptJson({ monthlyPaise: Math.round(monthly) * 100, source: "staff_signup" }), annualCtcPaiseEnc: encryptJson(yearlyPaise), createdBy: ctx.userId });
    const bank = readData(r).bank;
    if (bank) await tx.insert(schema.employeeBankDetails).values({ employeeId: empId, detailsEnc: encryptJson(bank), accountMasked: `••••${bank.account.slice(-4)}`, updatedBy: ctx.userId }).onConflictDoNothing();
    const [done2] = await tx.update(schema.staffSignups).set({ status: "approved", termsEnc: encryptJson(terms), reviewedBy: ctx.userId, reviewedAt: new Date(), reviewNote: terms.note || null, employeeId: empId, userId: uid, jobTitle, departmentId: dep.id, updatedAt: new Date() }).where(and(eq(schema.staffSignups.id, id), eq(schema.staffSignups.status, "submitted"))).returning({ id: schema.staffSignups.id });
    if (!done2) throw new WorkError("This form was just decided by someone else. Open it again.", "duplicate");
    // the salary itself is never written to the audit log
    await teamAudit({ actorUserId: ctx.userId, action: "staff_signup.approved", targetType: "staff_signup", targetId: id, details: { employeeId: empId, employeeCode: code, startDay: a.startDay, daysPerMonth: days, timing: `${a.timeFrom}-${a.timeTo}`, weeklyOff: a.weeklyOff } }, tx);
    return { code };
  });
  const setupLink = `${appUrl()}/admin/setup-password/?token=${setupToken}`;
  const payTable = [`Monthly salary: ₹${Math.round(monthly).toLocaleString("en-IN")} (before the deductions the law requires)`, `Working days: ${days} days in a month`, `Weekly off: ${a.weeklyOff}`, `Timing: ${clock(a.timeFrom)} to ${clock(a.timeTo)}`, ...(terms.note ? [`Note: ${terms.note}`] : [])].join("\n");
  await notify({ eventKey: `staff_signup.approved:${id}`, templateKey: "staff_join_approved", channels: ["email"], direct: true, to: { name: r.name, email: r.email, mobile: r.mobile }, vars: { employee_code: out.code, role_title: jobTitle, department: dep.name, start_date: fmtDate(startDate), pay_table: payTable, portal_link: setupLink, reference_id: r.ref }, record: { type: "staff_signup", id } });
  return { employeeCode: out.code, setupLink };
}
