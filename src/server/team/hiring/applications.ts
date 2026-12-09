import "server-only";
import { randomInt } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { verifyOtp } from "@/server/otp";
import { sha256 } from "@/server/security/crypto";
import { rateLimit } from "@/server/security/rate-limit";
import { newId } from "@/server/util/ids";
import { TERMINAL } from "@/lib/team/transitions";
import { authorize, can, listScope, type RecordFacts, type TeamContext } from "../authz";
import { teamAudit } from "../audit";
import { kickAutomation } from "../automation";
import { emitEvent, type Tx } from "../events";
import { FileError, saveTeamFile } from "../files";
import { codeOnScreen, deliveryMode } from "../settings";
import { HiringError, move, nextCounter, tellCandidate, timeline } from "./core";

// ------------------------------------------------------------------ candidate verification

export const CODE_PURPOSE = "candidate";
export const normEmail = (v: string) => v.trim().toLowerCase();
export const normMobile = (v: string) => v.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
const isMobile = (v: string) => /^[6-9]\d{9}$/.test(v);

/**
 * Send a 6-digit code to the candidate's email or mobile (10 minutes, 5 attempts, hashed at rest — the existing
 * otp_challenges table). In mock delivery mode nothing is sent: the code is returned so the screen can show it with
 * a "Simulated" label. In live mode email goes through the real transport; mobile codes need an approved WhatsApp
 * or SMS template, which does not exist yet, so only email can be verified.
 */
export async function requestCandidateCode(rawTarget: string, ip: string): Promise<{ ok: true; target: string; simulatedCode: string | null } | { ok: false; message: string }> {
  const target = rawTarget.includes("@") ? normEmail(rawTarget) : normMobile(rawTarget);
  if (!isEmail(target) && !isMobile(target)) return { ok: false, message: "Enter a valid email address or 10-digit mobile number." };
  const rl = await rateLimit(`cand:code:${ip}`, 8, 900);
  const rlT = await rateLimit(`cand:code:t:${target}`, 4, 900);
  if (!rl.ok || !rlT.ok) return { ok: false, message: "Too many codes requested. Please wait 15 minutes." };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const db = await getDb();
  await db.insert(schema.otpChallenges).values({ id: newId("otp"), target, purpose: CODE_PURPOSE, codeHash: sha256(`${CODE_PURPOSE}:${target}:${code}`), expiresAt: new Date(Date.now() + 10 * 60_000) });
  if (await codeOnScreen()) return { ok: true, target, simulatedCode: code };
  if (!isEmail(target)) return { ok: false, message: "Please use your email address to verify. Mobile verification is not available yet." };
  const { deliver } = await import("@/server/email/transport");
  const { senders } = await import("@/server/email/service");
  const from = (await senders()).find((s) => s.isDefault);
  const r = await deliver({ from: `${from?.displayName ?? "Vishwaship"} <${from?.email ?? "contact@vishwaship.in"}>`, to: target, subject: "Your Vishwaship verification code", text: `Your verification code is ${code}. It is valid for 10 minutes.`, html: `<p>Your verification code is <b>${code}</b>. It is valid for 10 minutes.</p>` });
  return r.ok ? { ok: true, target, simulatedCode: null } : { ok: false, message: "We could not send the code. Please try again in a minute." };
}

/** Find or create the candidate user (kind "candidate") and candidate record for a verified contact. */
async function upsertCandidate(tx: Tx, a: { name: string; email: string | null; mobile: string | null; city: string | null; verified: "email" | "mobile" }) {
  const now = new Date();
  const key = a.verified === "email" ? a.email! : a.mobile!;
  const [u] = await tx.select().from(schema.users).where(and(eq(schema.users.kind, "candidate"), a.verified === "email" ? eq(schema.users.email, key) : eq(schema.users.mobile, key)));
  let userId = u?.id;
  if (!userId) {
    userId = newId("usr");
    // the unverified second contact is kept on the candidate record only, so it can never collide with another account
    await tx.insert(schema.users).values({ id: userId, kind: "candidate", name: a.name, email: a.verified === "email" ? a.email : null, mobile: a.verified === "mobile" ? a.mobile : null,
      emailVerifiedAt: a.verified === "email" ? now : null, mobileVerifiedAt: a.verified === "mobile" ? now : null });
  }
  const [c] = await tx.select().from(schema.candidates).where(eq(schema.candidates.userId, userId));
  if (c) {
    await tx.update(schema.candidates).set({ name: a.name, email: a.email ?? c.email, mobile: a.mobile ?? c.mobile, city: a.city ?? c.city }).where(eq(schema.candidates.id, c.id));
    return { userId, candidateId: c.id };
  }
  const candidateId = newId("cand");
  await tx.insert(schema.candidates).values({ id: candidateId, userId, name: a.name, email: a.email, mobile: a.mobile, city: a.city,
    emailVerifiedAt: a.verified === "email" ? now : null, mobileVerifiedAt: a.verified === "mobile" ? now : null });
  return { userId, candidateId };
}

// ------------------------------------------------------------------ apply

export const ApplyInput = z.object({
  name: z.string().trim().min(2, "Enter your full name").max(100),
  email: z.string().trim().max(160).default(""),
  mobile: z.string().trim().max(20).default(""),
  city: z.string().trim().max(80).default(""),
  noticePeriodDays: z.union([z.literal(""), z.coerce.number().int().min(0).max(365)]).default("").transform((v) => (v === "" ? null : v)),
  expectedPay: z.string().trim().default("").transform((v) => (v ? Math.round(Number(v.replace(/[, ₹]/g, "")) * 100) : null)).refine((v) => v === null || (Number.isFinite(v) && v >= 0), "Enter expected yearly pay in rupees"),
  currentJob: z.string().trim().max(160).default(""),
  coverNote: z.string().trim().max(2000).default(""),
  privacyAck: z.literal(true, { errorMap: () => ({ message: "Please confirm the privacy notice to continue" }) }),
  verifyTarget: z.string().trim().min(3),
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
});

export async function vacancyByToken(token: string) {
  const db = await getDb();
  const [row] = await db.select({ v: schema.vacancies, r: schema.requisitions, d: schema.departments }).from(schema.vacancies)
    .innerJoin(schema.requisitions, eq(schema.requisitions.id, schema.vacancies.requisitionId))
    .innerJoin(schema.departments, eq(schema.departments.id, schema.vacancies.departmentId)).where(eq(schema.vacancies.publicToken, token));
  return row ?? null;
}

/**
 * A candidate applies through a vacancy-specific link. Requires a verified email or mobile. No identity or bank
 * documents are accepted at this stage — only the CV. Applying twice to the same vacancy returns the first application.
 */
export async function applyToVacancy(token: string, raw: unknown, cv: File | null, ip: string): Promise<{ applicationId: string; referenceId: string; userId: string; duplicate: boolean }> {
  const d = ApplyInput.parse(raw);
  const email = d.email ? normEmail(d.email) : null, mobile = d.mobile ? normMobile(d.mobile) : null;
  if (email && !isEmail(email)) throw new HiringError("Enter a valid email address.");
  if (mobile && !isMobile(mobile)) throw new HiringError("Enter a valid 10-digit mobile number.");
  const target = d.verifyTarget.includes("@") ? normEmail(d.verifyTarget) : normMobile(d.verifyTarget);
  const verified: "email" | "mobile" = target.includes("@") ? "email" : "mobile";
  if ((verified === "email" ? email : mobile) !== target) throw new HiringError("The verified contact must be the email or mobile on this form.");
  const row = await vacancyByToken(token);
  if (!row || row.v.status !== "open") throw new HiringError("This opening is not accepting applications right now.", "prerequisite");
  const rl = await rateLimit(`cand:apply:${ip}`, 10, 3600);
  if (!rl.ok) throw new HiringError("Too many applications from this connection. Please try again later.");
  const v = await verifyOtp(target, CODE_PURPOSE, d.code);
  if (!v.ok) throw new HiringError(v.message);

  const db = await getDb();
  const out = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const { userId, candidateId } = await upsertCandidate(tx, { name: d.name, email, mobile, city: d.city || null, verified });
    const [same] = await tx.select().from(schema.applications).where(and(eq(schema.applications.vacancyId, row.v.id), eq(schema.applications.candidateId, candidateId)));
    if (same) return { applicationId: same.id, referenceId: same.referenceId, userId, duplicate: true };
    // flag (never block) a likely duplicate: the same person, or the same email / mobile, has another application
    const contact = [email ? eq(schema.candidates.email, email) : null, mobile ? eq(schema.candidates.mobile, mobile) : null].filter((c): c is NonNullable<typeof c> => !!c);
    const others = await tx.select({ id: schema.applications.id }).from(schema.applications).innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
      .where(or(eq(schema.applications.candidateId, candidateId), ...contact)).orderBy(desc(schema.applications.createdAt)).limit(1);
    const n = await nextCounter(tx, "application");
    const id = newId("app"), referenceId = `VS-APP-${String(n).padStart(5, "0")}`;
    await tx.insert(schema.applications).values({ id, referenceId, vacancyId: row.v.id, departmentId: row.v.departmentId, candidateId, noticePeriodDays: d.noticePeriodDays,
      expectedPayPaise: d.expectedPay, currentJob: d.currentJob || null, coverNote: d.coverNote || null, privacyAckAt: new Date(), duplicateOf: others[0]?.id ?? null });
    await timeline(tx, { applicationId: id, recordType: "application", recordId: id, event: "received", actor: { id: userId, kind: "candidate" }, candidateVisible: true });
    await teamAudit({ actorUserId: userId, actorKind: "candidate", action: "application.received", targetType: "application", targetId: id, after: { status: "received", vacancyId: row.v.id } }, tx);
    await emitEvent(tx, { type: "application.received", recordType: "application", recordId: id, actorUserId: userId, payload: { applicationId: id } });
    return { applicationId: id, referenceId, userId, duplicate: false };
  });
  if (!out.duplicate && cv && cv.size > 0) {
    try {
      const f = await saveTeamFile({ ownerType: "application", ownerId: out.applicationId, kind: "cv", file: cv, uploadedBy: out.userId });
      await db.update(schema.applications).set({ cvFileId: f.id }).where(eq(schema.applications.id, out.applicationId));
    } catch (e) { if (!(e instanceof FileError)) throw e; /* the application stands; the candidate can add the CV from their portal */ }
  }
  await kickAutomation(); // the "application acknowledgement" rule sends the received message
  return out;
}

/** HR adds a candidate directly (walk-in, referral). The candidate's contact is not verified yet and is marked so. */
export async function addCandidateByHr(ctx: TeamContext, a: { vacancyId: string; name: string; email?: string; mobile?: string; note?: string }) {
  const db = await getDb();
  const [v] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.id, a.vacancyId));
  if (!v) throw new HiringError("Vacancy not found.", "not_found");
  authorize(ctx, "application", "create", { departmentId: v.departmentId });
  const email = a.email ? normEmail(a.email) : null, mobile = a.mobile ? normMobile(a.mobile) : null;
  if (a.name.trim().length < 2) throw new HiringError("Enter the candidate's name.");
  if (!email && !mobile) throw new HiringError("Enter an email address or a mobile number.");
  if ((email && !isEmail(email)) || (mobile && !isMobile(mobile))) throw new HiringError("Check the email address and mobile number.");
  return db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const contact = [email ? eq(schema.candidates.email, email) : null, mobile ? eq(schema.candidates.mobile, mobile) : null].filter((c): c is NonNullable<typeof c> => !!c);
    const [existing] = await tx.select().from(schema.candidates).where(or(...contact));
    const candidateId = existing?.id ?? newId("cand");
    if (!existing) await tx.insert(schema.candidates).values({ id: candidateId, name: a.name.trim(), email, mobile });
    const [same] = await tx.select().from(schema.applications).where(and(eq(schema.applications.vacancyId, v.id), eq(schema.applications.candidateId, candidateId)));
    if (same) throw new HiringError(`This person already applied to this opening (${same.referenceId}).`, "duplicate");
    const [other] = await tx.select({ id: schema.applications.id }).from(schema.applications).where(eq(schema.applications.candidateId, candidateId)).limit(1);
    const n = await nextCounter(tx, "application");
    const id = newId("app");
    await tx.insert(schema.applications).values({ id, referenceId: `VS-APP-${String(n).padStart(5, "0")}`, vacancyId: v.id, departmentId: v.departmentId, candidateId, source: "added_by_hr", assignedTo: ctx.userId, duplicateOf: other?.id ?? null });
    await timeline(tx, { applicationId: id, recordType: "application", recordId: id, event: "added_by_hr", actor: { id: ctx.userId, kind: "staff" }, note: a.note ?? null });
    await teamAudit({ actorUserId: ctx.userId, action: "application.added_by_hr", targetType: "application", targetId: id, after: { status: "received" } }, tx);
    return id;
  });
}

// ------------------------------------------------------------------ reading (scope-filtered)

export async function panelUserIds(applicationId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select({ u: schema.interviewPanel.userId }).from(schema.interviewPanel).innerJoin(schema.interviews, eq(schema.interviews.id, schema.interviewPanel.interviewId))
    .where(and(eq(schema.interviews.applicationId, applicationId), ne(schema.interviews.status, "cancelled")));
  return rows.map((r) => r.u);
}
export async function applicationFacts(app: { id: string; departmentId: string; assignedTo: string | null }): Promise<RecordFacts> {
  return { departmentId: app.departmentId, assignedUserIds: [app.assignedTo, ...(await panelUserIds(app.id))] };
}

export interface AppFilters { departmentId?: string; status?: string; vacancyId?: string; q?: string; from?: Date | null; to?: Date | null; assignedToMe?: boolean }
export async function listApplications(ctx: TeamContext, f: AppFilters = {}) {
  const sc = listScope(ctx, "application");
  if (sc.none) return [];
  const db = await getDb();
  const conds = [];
  if (!sc.all) {
    const mine = sc.assigned ? (await db.select({ id: schema.interviews.applicationId }).from(schema.interviewPanel).innerJoin(schema.interviews, eq(schema.interviews.id, schema.interviewPanel.interviewId)).where(eq(schema.interviewPanel.userId, ctx.userId))).map((r) => r.id) : [];
    const parts = [
      sc.departmentIds.length ? inArray(schema.applications.departmentId, sc.departmentIds) : null,
      sc.assigned ? eq(schema.applications.assignedTo, ctx.userId) : null,
      mine.length ? inArray(schema.applications.id, mine) : null,
    ].filter((p): p is NonNullable<typeof p> => !!p);
    if (!parts.length) return [];
    conds.push(or(...parts)!);
  }
  if (f.departmentId) conds.push(eq(schema.applications.departmentId, f.departmentId));
  if (f.status) conds.push(eq(schema.applications.status, f.status));
  if (f.vacancyId) conds.push(eq(schema.applications.vacancyId, f.vacancyId));
  if (f.assignedToMe) conds.push(eq(schema.applications.assignedTo, ctx.userId));
  if (f.from) conds.push(gt(schema.applications.createdAt, f.from));
  const rows = await db.select({ app: schema.applications, cand: schema.candidates, vac: schema.vacancies, dep: schema.departments }).from(schema.applications)
    .innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
    .innerJoin(schema.vacancies, eq(schema.vacancies.id, schema.applications.vacancyId))
    .innerJoin(schema.departments, eq(schema.departments.id, schema.applications.departmentId))
    .where(conds.length ? and(...conds) : undefined).orderBy(desc(schema.applications.updatedAt)).limit(1000);
  const q = f.q?.trim().toLowerCase();
  return rows.filter((r) => (!f.to || r.app.createdAt <= f.to) && (!q || `${r.cand.name} ${r.cand.email ?? ""} ${r.cand.mobile ?? ""} ${r.app.referenceId} ${r.vac.title}`.toLowerCase().includes(q)));
}

export async function getApplication(ctx: TeamContext, id: string) {
  const db = await getDb();
  const [row] = await db.select({ app: schema.applications, cand: schema.candidates, vac: schema.vacancies, dep: schema.departments, req: schema.requisitions }).from(schema.applications)
    .innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
    .innerJoin(schema.vacancies, eq(schema.vacancies.id, schema.applications.vacancyId))
    .innerJoin(schema.requisitions, eq(schema.requisitions.id, schema.vacancies.requisitionId))
    .innerJoin(schema.departments, eq(schema.departments.id, schema.applications.departmentId)).where(eq(schema.applications.id, id));
  if (!row) return null;
  const facts = await applicationFacts(row.app);
  authorize(ctx, "application", "view", facts);
  return { ...row, facts };
}

export async function applicationTimeline(applicationId: string, candidateOnly = false) {
  const db = await getDb();
  return db.select().from(schema.applicationEvents)
    .where(and(eq(schema.applicationEvents.applicationId, applicationId), candidateOnly ? eq(schema.applicationEvents.candidateVisible, true) : undefined))
    .orderBy(desc(schema.applicationEvents.createdAt)).limit(300);
}

// ------------------------------------------------------------------ staff actions

const CANDIDATE_VISIBLE = new Set(["shortlist", "request_info", "reject", "withdraw", "select"]);
const DEFAULT_DECLINE = "Thank you for your time. We will not be moving forward with your application this time.";

/** Screening moves: start_screening, shortlist, hold, resume, request_info, info_received, reject. */
export async function applicationAction(ctx: TeamContext, id: string, event: "start_screening" | "shortlist" | "hold" | "resume" | "request_info" | "info_received" | "reject", input: { reason?: string; message?: string } = {}) {
  const db = await getDb();
  const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, id));
  if (!app) throw new HiringError("Application not found.", "not_found");
  const facts = await applicationFacts(app);
  authorize(ctx, "application", event === "reject" ? "reject" : event === "request_info" ? "send" : "edit", facts);
  const reason = input.reason?.trim() ?? "", message = input.message?.trim() ?? "";
  if ((event === "hold" || event === "reject") && !reason) throw new HiringError("Please give an internal reason.", "prerequisite");
  if (event === "request_info" && !message) throw new HiringError("Write what you need from the candidate.", "prerequisite");
  if (event === "reject") {
    const open = await db.select({ id: schema.offers.id }).from(schema.offers).where(and(eq(schema.offers.applicationId, id), inArray(schema.offers.status, ["pending_approval", "approved", "sent", "accepted"])));
    if (open.length) throw new HiringError("This candidate has an open offer. Revoke the offer first, then reject.", "prerequisite");
  }
  await db.transaction(async (tx) => {
    await move(tx as unknown as Tx, {
      record: "application", id, event, actor: { id: ctx.userId, kind: "staff" }, applicationId: id, reason: reason || null, candidateVisible: CANDIDATE_VISIBLE.has(event),
      // the internal reason never goes on a candidate-visible timeline entry: only the separate candidate message does
      note: event === "reject" ? message || DEFAULT_DECLINE : event === "request_info" ? message : null,
      patch: event === "reject" ? { rejectReasonInternal: reason, rejectMessageCandidate: message || DEFAULT_DECLINE, version: app.version + 1 } : { version: app.version + 1, ...(app.assignedTo ? {} : { assignedTo: ctx.userId }) },
    });
    if (event === "hold") await tx.insert(schema.applicationNotes).values({ id: newId("note"), applicationId: id, authorUserId: ctx.userId, body: `On hold: ${reason}` });
  });
  const tpl = { shortlist: "application_shortlisted", request_info: "info_requested", reject: "application_declined" }[event as string];
  if (tpl) await tellCandidate(id, `application.${event}:${id}:${app.version + 1}`, tpl);
  await kickAutomation();
}

export async function assignApplication(ctx: TeamContext, id: string, userId: string | null) {
  const db = await getDb();
  const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, id));
  if (!app) throw new HiringError("Application not found.", "not_found");
  authorize(ctx, "application", "assign", await applicationFacts(app));
  await db.transaction(async (tx) => {
    await tx.update(schema.applications).set({ assignedTo: userId, updatedAt: new Date() }).where(eq(schema.applications.id, id));
    await timeline(tx as unknown as Tx, { applicationId: id, recordType: "application", recordId: id, event: "assigned", actor: { id: ctx.userId, kind: "staff" } });
    await teamAudit({ actorUserId: ctx.userId, action: "application.assign", targetType: "application", targetId: id, before: { assignedTo: app.assignedTo }, after: { assignedTo: userId } }, tx);
  });
}

/** Internal notes: staff only. No candidate route reads this table. */
export async function addNote(ctx: TeamContext, applicationId: string, body: string) {
  if (!body.trim()) throw new HiringError("Write a note first.");
  const db = await getDb();
  const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, applicationId));
  if (!app) throw new HiringError("Application not found.", "not_found");
  authorize(ctx, "notes", "create", await applicationFacts(app));
  await db.insert(schema.applicationNotes).values({ id: newId("note"), applicationId, authorUserId: ctx.userId, body: body.trim().slice(0, 4000) });
}
export async function listNotes(ctx: TeamContext, app: { id: string; departmentId: string; assignedTo: string | null }) {
  if (!can(ctx, "notes", "view", await applicationFacts(app))) return null; // null = the tab is not shown at all
  const db = await getDb();
  return db.select({ n: schema.applicationNotes, author: schema.users.name }).from(schema.applicationNotes).leftJoin(schema.users, eq(schema.users.id, schema.applicationNotes.authorUserId))
    .where(eq(schema.applicationNotes.applicationId, app.id)).orderBy(desc(schema.applicationNotes.createdAt));
}

// ------------------------------------------------------------------ candidate side

/** The candidate's own applications. Only candidate-safe fields: no internal reason, no notes, no assignee. */
export async function candidateApplications(userId: string) {
  const db = await getDb();
  const rows = await db.select({ app: schema.applications, vac: schema.vacancies, dep: schema.departments, cand: schema.candidates }).from(schema.applications)
    .innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
    .innerJoin(schema.vacancies, eq(schema.vacancies.id, schema.applications.vacancyId))
    .innerJoin(schema.departments, eq(schema.departments.id, schema.applications.departmentId))
    .where(and(eq(schema.candidates.userId, userId), isNotNull(schema.candidates.userId))).orderBy(desc(schema.applications.createdAt));
  return rows.map(({ app, vac, dep, cand }) => ({
    id: app.id, referenceId: app.referenceId, status: app.status, roleTitle: vac.title, department: dep.name, appliedAt: app.createdAt, hasCv: !!app.cvFileId,
    messageFromHr: app.status === "rejected" ? app.rejectMessageCandidate : null, candidateName: cand.name, canWithdraw: !TERMINAL.application.includes(app.status),
  }));
}

/** Ownership check used by every candidate action. */
export async function candidateOwnsApplication(userId: string, applicationId: string) {
  const db = await getDb();
  const [row] = await db.select({ app: schema.applications }).from(schema.applications).innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
    .where(and(eq(schema.applications.id, applicationId), eq(schema.candidates.userId, userId)));
  return row?.app ?? null;
}

export async function withdrawApplication(userId: string, applicationId: string) {
  const app = await candidateOwnsApplication(userId, applicationId);
  if (!app) throw new HiringError("Application not found.", "not_found");
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await move(tx, { record: "application", id: applicationId, event: "withdraw", actor: { id: userId, kind: "candidate" }, applicationId, candidateVisible: true, patch: { withdrawnAt: new Date(), version: app.version + 1 } });
    // an offer that is out with a withdrawn candidate stops being valid
    const open = await tx.select().from(schema.offers).where(and(eq(schema.offers.applicationId, applicationId), inArray(schema.offers.status, ["draft", "pending_approval", "approved", "sent"])));
    for (const o of open) {
      await move(tx, { record: "offer", id: o.id, event: "revoke", actor: { id: null, kind: "system" }, applicationId, reason: "Candidate withdrew" });
      await tx.update(schema.offerLinks).set({ status: "revoked" }).where(and(eq(schema.offerLinks.offerId, o.id), eq(schema.offerLinks.status, "active")));
    }
  });
  await kickAutomation();
}

/** Candidate replies to an information request from their portal. */
export async function candidateReply(userId: string, applicationId: string, reply: string) {
  const app = await candidateOwnsApplication(userId, applicationId);
  if (!app) throw new HiringError("Application not found.", "not_found");
  if (!reply.trim()) throw new HiringError("Write your reply first.");
  const db = await getDb();
  await db.transaction(async (tx) => {
    await move(tx as unknown as Tx, { record: "application", id: applicationId, event: "info_received", actor: { id: userId, kind: "candidate" }, applicationId, candidateVisible: true, note: reply.trim().slice(0, 2000), patch: { version: app.version + 1 } });
  });
}
