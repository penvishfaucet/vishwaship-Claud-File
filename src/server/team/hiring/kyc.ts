import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { authorize, can, canSeeField, Forbidden, logSensitiveView, requireStepUp, type TeamContext } from "../authz";
import { teamAudit } from "../audit";
import { kickAutomation } from "../automation";
import type { Tx } from "../events";
import { FileError, issueFileLink, saveTeamFile } from "../files";
import { applicationFacts, candidateOwnsApplication } from "./applications";
import { HiringError, move, tellCandidate } from "./core";

/** Latest attempt per requirement for an application. */
export async function kycState(applicationId: string) {
  const db = await getDb();
  const subs = await db.select({ s: schema.kycSubmissions, r: schema.kycRequirements }).from(schema.kycSubmissions)
    .innerJoin(schema.kycRequirements, eq(schema.kycRequirements.id, schema.kycSubmissions.requirementId))
    .where(eq(schema.kycSubmissions.applicationId, applicationId)).orderBy(asc(schema.kycRequirements.sort), desc(schema.kycSubmissions.attempt));
  const latest = new Map<string, (typeof subs)[number]>();
  for (const x of subs) if (!latest.has(x.r.id)) latest.set(x.r.id, x);
  const items = [...latest.values()].map((x) => ({ ...x, history: subs.filter((h) => h.r.id === x.r.id && h.s.id !== x.s.id).map((h) => h.s) }));
  const required = items.filter((i) => i.r.required);
  return { items, started: items.length > 0, allRequiredVerified: required.length > 0 && required.every((i) => i.s.status === "verified"), pendingReview: items.filter((i) => i.s.status === "submitted").length };
}

async function offerSigned(applicationId: string) {
  const db = await getDb();
  const [s] = await db.select({ id: schema.signatures.id }).from(schema.signatures).where(and(eq(schema.signatures.applicationId, applicationId), eq(schema.signatures.status, "signed")));
  return !!s;
}

/** The candidate uploads (or re-uploads) one document. A re-upload keeps the earlier attempt and opens the next one. */
export async function submitKycDocument(userId: string, applicationId: string, requirementId: string, file: File, a: { last4?: string; reuploadReason?: string } = {}) {
  const app = await candidateOwnsApplication(userId, applicationId);
  if (!app) throw new HiringError("Application not found.", "not_found");
  if (!(await offerSigned(applicationId))) throw new HiringError("Documents can be uploaded after the offer is signed.", "prerequisite");
  const db = await getDb();
  const [cur] = await db.select({ s: schema.kycSubmissions, r: schema.kycRequirements }).from(schema.kycSubmissions).innerJoin(schema.kycRequirements, eq(schema.kycRequirements.id, schema.kycSubmissions.requirementId))
    .where(and(eq(schema.kycSubmissions.applicationId, applicationId), eq(schema.kycSubmissions.requirementId, requirementId))).orderBy(desc(schema.kycSubmissions.attempt)).limit(1);
  if (!cur) throw new HiringError("This document has not been requested.", "not_found");
  if (!["requested", "needs_correction", "submitted"].includes(cur.s.status)) throw new HiringError("This document is already checked. HR will ask if anything more is needed.", "prerequisite");
  const last4 = (a.last4 ?? "").replace(/\D/g, "").slice(-4);
  let saved;
  try { saved = await saveTeamFile({ ownerType: "kyc", ownerId: applicationId, kind: "kyc", sensitivity: "kyc", file, uploadedBy: userId }); }
  catch (e) { if (e instanceof FileError) throw new HiringError(e.message); throw e; }
  const masked = cur.r.maskNumber && last4.length === 4 ? `•••• ${last4}` : null;
  let subId = cur.s.id;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    if (cur.s.status === "submitted") {
      // replaced before review: same attempt, new file
      await tx.update(schema.kycSubmissions).set({ fileId: saved.id, maskedNumber: masked, submittedAt: new Date() }).where(eq(schema.kycSubmissions.id, cur.s.id));
      await teamAudit({ actorUserId: userId, actorKind: "candidate", action: "kyc.replace_file", targetType: "kyc", targetId: cur.s.id }, tx);
      return;
    }
    if (cur.s.status === "needs_correction") {
      subId = newId("kyc");
      await tx.insert(schema.kycSubmissions).values({ id: subId, applicationId, requirementId, attempt: cur.s.attempt + 1, status: "needs_correction", reuploadReason: a.reuploadReason?.trim().slice(0, 300) || null });
    }
    await move(tx, { record: "kyc", id: subId, event: "submit", actor: { id: userId, kind: "candidate" }, applicationId, candidateVisible: true, note: cur.r.name, patch: { fileId: saved.id, maskedNumber: masked, submittedAt: new Date() } });
  });
  await tellCandidate(applicationId, `kyc.submitted:${subId}`, "kyc_submitted", { document_name: cur.r.name });
  await kickAutomation();
}

/** HR decision on one document. A named, authorised person; needs the KYC documents grant and the second sign-in step. */
export async function reviewKycDocument(ctx: TeamContext, submissionId: string, event: "verify" | "needs_correction" | "reject" | "reopen", reason = "") {
  const db = await getDb();
  const [row] = await db.select({ s: schema.kycSubmissions, r: schema.kycRequirements, app: schema.applications }).from(schema.kycSubmissions)
    .innerJoin(schema.kycRequirements, eq(schema.kycRequirements.id, schema.kycSubmissions.requirementId))
    .innerJoin(schema.applications, eq(schema.applications.id, schema.kycSubmissions.applicationId)).where(eq(schema.kycSubmissions.id, submissionId));
  if (!row) throw new HiringError("Document not found.", "not_found");
  authorize(ctx, "kyc", event === "verify" ? "approve" : "reject", await applicationFacts(row.app));
  if (!canSeeField(ctx, "kyc_documents")) throw new Forbidden("kyc", "approve", "You need the KYC documents permission to review documents.");
  await requireStepUp(ctx);
  if (event !== "verify" && !reason.trim()) throw new HiringError("Give a reason the candidate can understand.", "prerequisite");
  await db.transaction(async (tx) => {
    await move(tx as unknown as Tx, { record: "kyc", id: submissionId, event, actor: { id: ctx.userId, kind: "staff" }, applicationId: row.app.id, candidateVisible: true, reason: reason || null, note: row.r.name,
      patch: { reviewerUserId: ctx.userId, reviewReason: reason.trim() || null, reviewedAt: new Date() } });
  });
  if (event !== "verify") await tellCandidate(row.app.id, `kyc.${event}:${submissionId}:${Date.now()}`, "kyc_correction", { document_name: row.r.name, correction_reason: reason.trim() });
  else if ((await kycState(row.app.id)).allRequiredVerified) await tellCandidate(row.app.id, `kyc.all_verified:${row.app.id}`, "kyc_approved");
  await kickAutomation();
}

/** Staff view of the documents. File links are issued only through kycFileLink(). */
export async function kycForApplication(ctx: TeamContext, app: { id: string; departmentId: string; assignedTo: string | null }) {
  if (!can(ctx, "kyc", "view", await applicationFacts(app))) return null;
  return { ...(await kycState(app.id)), canOpenFiles: canSeeField(ctx, "kyc_documents") };
}

/** An expiring link to one KYC file for staff: explicit grant + second step + logged view + logged link. */
export async function kycFileLink(ctx: TeamContext, submissionId: string): Promise<string> {
  const db = await getDb();
  const [row] = await db.select({ s: schema.kycSubmissions, app: schema.applications }).from(schema.kycSubmissions).innerJoin(schema.applications, eq(schema.applications.id, schema.kycSubmissions.applicationId)).where(eq(schema.kycSubmissions.id, submissionId));
  if (!row?.s.fileId) throw new HiringError("No file uploaded yet.", "not_found");
  authorize(ctx, "kyc", "view", await applicationFacts(row.app));
  if (!canSeeField(ctx, "kyc_documents")) throw new Forbidden("kyc", "view", "You do not have permission to open KYC documents.");
  await requireStepUp(ctx);
  await logSensitiveView(ctx, "kyc_documents", "kyc", submissionId);
  return issueFileLink({ fileId: row.s.fileId, viewerId: ctx.userId, viewerKind: "staff", purpose: "kyc_review" });
}

/** KYC work queue for the KYC & Onboarding page: applications with documents waiting for review, or all verified and waiting to join. */
export async function kycQueue(ctx: TeamContext) {
  if (!can(ctx, "kyc", "view")) return [];
  const db = await getDb();
  const apps = await db.select({ app: schema.applications, cand: schema.candidates, vac: schema.vacancies }).from(schema.applications)
    .innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId)).innerJoin(schema.vacancies, eq(schema.vacancies.id, schema.applications.vacancyId))
    .where(inArray(schema.applications.id, db.select({ id: schema.kycSubmissions.applicationId }).from(schema.kycSubmissions))).orderBy(desc(schema.applications.updatedAt)).limit(300);
  const out = [];
  for (const a of apps) {
    if (!can(ctx, "kyc", "view", await applicationFacts(a.app))) continue;
    const st = await kycState(a.app.id);
    const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.applicationId, a.app.id));
    out.push({ ...a, kyc: st, employee: emp ?? null });
  }
  return out;
}

export async function listKycRequirements() {
  const db = await getDb();
  return db.select().from(schema.kycRequirements).where(eq(schema.kycRequirements.active, true)).orderBy(asc(schema.kycRequirements.sort));
}
