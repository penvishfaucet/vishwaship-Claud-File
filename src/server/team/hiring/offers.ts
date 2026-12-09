import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { decryptJson, encryptJson, sha256 } from "@/server/security/crypto";
import { newId, randomToken } from "@/server/util/ids";
import { renderTemplateBody } from "@/lib/team/templates";
import { authorize, can, canSeeField, Forbidden, listScope, logSensitiveView, requireStepUp, type TeamContext } from "../authz";
import { onApprovalDecided, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { kickAutomation } from "../automation";
import type { Tx } from "../events";
import { fileMeta, saveTeamFile } from "../files";
import { COMPANY_NAME, resolveTemplate } from "../notifications";
import { hiringSettings } from "../settings";
import { applicationFacts } from "./applications";
import { appUrl, applicationBundle, fmtDate, fmtINR, HiringError, move, superAdminIds, tellCandidate, tellStaff, timeline } from "./core";
import { buildMockCallback, type ESignCallback, esignProvider } from "./esign";
import { renderLetterPdf } from "./offer-pdf";
import { EMPLOYMENT_TYPES } from "./requisitions";

export interface PayLine { label: string; monthlyPaise: number }
export interface OfferTerms { jobTitle: string; templateType: string; pay: PayLine[]; annualCtcPaise: number; startDate: string | null; probationMonths: number | null; noticePeriodDays: number | null; perks: string[]; version: number }

const rupeesToPaise = (v: string) => Math.round(Number(String(v).replace(/[, ₹]/g, "")) * 100);
export const OfferInput = z.object({
  templateType: z.enum(EMPLOYMENT_TYPES),
  jobTitle: z.string().trim().min(2, "Enter the job title").max(120),
  pay: z.array(z.object({ label: z.string().trim().min(1).max(60), monthly: z.string().trim().min(1) })).min(1, "Add at least one pay component").max(12),
  startDate: z.string().optional().default(""),
  probationMonths: z.union([z.literal(""), z.coerce.number().int().min(0).max(24)]).default("").transform((v) => (v === "" ? null : v)),
  noticePeriodDays: z.union([z.literal(""), z.coerce.number().int().min(0).max(365)]).default("").transform((v) => (v === "" ? null : v)),
  perks: z.array(z.string()).max(20).default([]),
  outOfBandReason: z.string().trim().max(500).default(""),
});

const annual = (pay: PayLine[]) => pay.reduce((t, p) => t + p.monthlyPaise, 0) * 12;
/** Hash of the terms that matter. Approved terms are frozen: the hash is checked again at approval and before sending. */
export function termsHash(t: OfferTerms): string {
  const canon = { jobTitle: t.jobTitle, templateType: t.templateType, pay: t.pay.map((p) => [p.label, p.monthlyPaise]), annualCtcPaise: t.annualCtcPaise, startDate: t.startDate, probationMonths: t.probationMonths, noticePeriodDays: t.noticePeriodDays, perks: [...t.perks].sort(), version: t.version };
  return createHash("sha256").update(JSON.stringify(canon)).digest("hex");
}
type OfferRow = typeof schema.offers.$inferSelect;
function termsOf(o: OfferRow): OfferTerms {
  return { jobTitle: o.jobTitle, templateType: o.templateType, pay: decryptJson<PayLine[]>(o.payEnc), annualCtcPaise: Number(decryptJson<number>(o.annualCtcPaiseEnc)),
    startDate: o.startDate ? o.startDate.toISOString().slice(0, 10) : null, probationMonths: o.probationMonths, noticePeriodDays: o.noticePeriodDays, perks: (o.perks as string[]) ?? [], version: o.version };
}

async function bandOf(applicationId: string) {
  const db = await getDb();
  const [row] = await db.select({ min: schema.requisitions.bandMinPaise, max: schema.requisitions.bandMaxPaise }).from(schema.applications)
    .innerJoin(schema.vacancies, eq(schema.vacancies.id, schema.applications.vacancyId)).innerJoin(schema.requisitions, eq(schema.requisitions.id, schema.vacancies.requisitionId)).where(eq(schema.applications.id, applicationId));
  return row ?? { min: null, max: null };
}
export const isOutOfBand = (annualPaise: number, band: { min: number | null; max: number | null }) => (band.max != null && annualPaise > band.max) || (band.min != null && annualPaise < band.min);

async function loadOffer(id: string) {
  const db = await getDb();
  const [row] = await db.select({ o: schema.offers, app: schema.applications }).from(schema.offers).innerJoin(schema.applications, eq(schema.applications.id, schema.offers.applicationId)).where(eq(schema.offers.id, id));
  if (!row) throw new HiringError("Offer not found.", "not_found");
  return row;
}
const revokeLinks = (tx: Tx, offerId: string) => tx.update(schema.offerLinks).set({ status: "revoked" }).where(and(eq(schema.offerLinks.offerId, offerId), eq(schema.offerLinks.status, "active")));

/**
 * Create the first draft, edit a draft, or — when the offer has already been submitted, approved or sent — create an
 * AMENDED version: the old version is revoked with all its links and pending approval, and the new one starts as a
 * draft that needs approval again.
 */
export async function saveOffer(ctx: TeamContext, applicationId: string, raw: unknown): Promise<string> {
  const d = OfferInput.parse(raw);
  const db = await getDb();
  const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, applicationId));
  if (!app) throw new HiringError("Application not found.", "not_found");
  const facts = await applicationFacts(app);
  if (!canSeeField(ctx, "salary")) throw new Forbidden("offer", "edit", "You need the salary permission to draft an offer.");
  if (app.status !== "selected") throw new HiringError("Record the final HR decision (selected) before drafting an offer.", "prerequisite");
  const pay: PayLine[] = d.pay.map((p) => ({ label: p.label, monthlyPaise: rupeesToPaise(p.monthly) }));
  if (pay.some((p) => !Number.isFinite(p.monthlyPaise) || p.monthlyPaise < 0)) throw new HiringError("Enter each pay amount in rupees.");
  const catalogue = (await db.select().from(schema.perkCatalogue).where(eq(schema.perkCatalogue.active, true))).map((p) => p.key);
  if (d.perks.some((p) => !catalogue.includes(p))) throw new HiringError("Perks can only be chosen from the approved catalogue.", "prerequisite");
  const ctc = annual(pay), oob = isOutOfBand(ctc, await bandOf(applicationId));
  const startDate = d.startDate ? new Date(`${d.startDate}T00:00:00+05:30`) : null;
  const values = { templateType: d.templateType, jobTitle: d.jobTitle, payEnc: encryptJson(pay), annualCtcPaiseEnc: encryptJson(ctc), startDate, probationMonths: d.probationMonths, noticePeriodDays: d.noticePeriodDays,
    perks: d.perks, outOfBand: oob, outOfBandReason: oob ? d.outOfBandReason || null : null, updatedAt: new Date() };
  const [latest] = await db.select().from(schema.offers).where(eq(schema.offers.applicationId, applicationId)).orderBy(desc(schema.offers.version)).limit(1);
  authorize(ctx, "offer", latest ? "edit" : "create", facts);

  return db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    if (latest?.status === "draft") {
      await tx.update(schema.offers).set(values).where(and(eq(schema.offers.id, latest.id), eq(schema.offers.status, "draft")));
      await teamAudit({ actorUserId: ctx.userId, action: "offer.edit", targetType: "offer", targetId: latest.id, details: { version: latest.version, outOfBand: oob } }, tx);
      return latest.id;
    }
    if (latest && ["accepted"].includes(latest.status)) throw new HiringError("This offer was already accepted. It cannot be changed.", "prerequisite");
    if (latest && ["pending_approval", "approved", "sent"].includes(latest.status)) {
      // material edit of a submitted / approved / sent offer: the old version and everything hanging off it stops
      await move(tx, { record: "offer", id: latest.id, event: "revoke", actor: { id: ctx.userId, kind: "staff" }, applicationId, reason: "Amended: replaced by a new version" });
      await revokeLinks(tx, latest.id);
      await tx.update(schema.approvals).set({ status: "cancelled", reason: "Superseded: the offer was amended", decidedAt: new Date() })
        .where(and(eq(schema.approvals.recordType, "offer"), eq(schema.approvals.recordId, latest.id), eq(schema.approvals.status, "pending")));
    }
    const id = newId("ofr"), version = (latest?.version ?? 0) + 1;
    await tx.insert(schema.offers).values({ id, applicationId, departmentId: app.departmentId, version, ...values, createdBy: ctx.userId });
    await timeline(tx, { applicationId, recordType: "offer", recordId: id, event: latest ? "offer_amended" : "offer_drafted", actor: { id: ctx.userId, kind: "staff" }, note: `Version ${version}` });
    await teamAudit({ actorUserId: ctx.userId, action: latest ? "offer.amend" : "offer.create", targetType: "offer", targetId: id, details: { version, outOfBand: oob, replaces: latest?.id ?? null } }, tx);
    return id;
  });
}

export async function submitOffer(ctx: TeamContext, offerId: string) {
  const { o, app } = await loadOffer(offerId);
  authorize(ctx, "offer", "edit", await applicationFacts(app));
  if (!o.startDate) throw new HiringError("Add the start date before submitting.", "prerequisite");
  if (o.outOfBand && !(o.outOfBandReason ?? "").trim()) throw new HiringError("This offer is outside the salary band. Add a written reason before submitting.", "prerequisite");
  const hash = termsHash(termsOf(o));
  const b = await applicationBundle(app.id);
  const db = await getDb();
  let approvalId = "";
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await move(tx, { record: "offer", id: offerId, event: "submit", actor: { id: ctx.userId, kind: "staff" }, applicationId: app.id, patch: { termsHash: hash } });
    // every offer goes to the Super Admin (owner decision 08 Dec 2026); out-of-band offers are an "exception" approval
    approvalId = await requestApproval(tx, { kind: o.outOfBand ? "exception" : "compensation", recordType: "offer", recordId: offerId, recordVersion: o.version, departmentId: o.departmentId,
      title: `Offer: ${b.cand.name} — ${o.jobTitle}`, summary: o.outOfBand ? `Outside the salary band. Reason: ${o.outOfBandReason}` : "Within the salary band", requestedBy: o.createdBy });
  });
  await tellStaff(await superAdminIds(), `approval.requested:${approvalId}`, { title: `Approve offer: ${b.cand.name} — ${o.jobTitle}`, link: "/team/approvals/", record: { type: "offer", id: offerId } });
  await kickAutomation();
}

onApprovalDecided("offer", async (tx, a, decision, ctx, reason) => {
  const [o] = await tx.select().from(schema.offers).where(eq(schema.offers.id, a.recordId));
  if (!o) throw new HiringError("Offer not found.", "not_found");
  if (o.version !== a.recordVersion || o.status !== "pending_approval") throw new HiringError("This offer changed after it was sent for approval. Open the newer approval.", "prerequisite");
  authorize(ctx, "offer", "approve", { departmentId: o.departmentId });
  if (decision === "approved") {
    await requireStepUp(ctx, tx);
    if (termsHash(termsOf(o)) !== o.termsHash) throw new HiringError("The offer terms do not match what was submitted. Ask HR to submit it again.", "prerequisite");
    await move(tx, { record: "offer", id: o.id, event: "approve", actor: { id: ctx.userId, kind: "staff" }, applicationId: o.applicationId, patch: { approvedBy: ctx.userId, approvedAt: new Date() } });
  } else if (decision === "changes_requested") {
    await move(tx, { record: "offer", id: o.id, event: "request_changes", actor: { id: ctx.userId, kind: "staff" }, applicationId: o.applicationId, reason });
  } else {
    await move(tx, { record: "offer", id: o.id, event: "revoke", actor: { id: ctx.userId, kind: "staff" }, applicationId: o.applicationId, reason });
  }
});

/** Text of the letter for one offer version, from the template in force. */
async function letterFor(o: OfferRow, terms: OfferTerms, validDays: number) {
  const b = await applicationBundle(o.applicationId);
  const key = `appointment_letter_${o.templateType}`;
  const tpl = await resolveTemplate(key, "document");
  if (!tpl) throw new HiringError("The letter template for this offer type is missing.", "prerequisite");
  const db = await getDb();
  const perks = terms.perks.length ? (await db.select().from(schema.perkCatalogue).where(inArray(schema.perkCatalogue.key, terms.perks))).map((p) => p.name).join(", ") : "As per company policy";
  const [req] = await db.select({ location: schema.requisitions.location }).from(schema.vacancies).innerJoin(schema.requisitions, eq(schema.requisitions.id, schema.vacancies.requisitionId)).where(eq(schema.vacancies.id, b.app.vacancyId));
  const expiry = new Date(Date.now() + validDays * 86400_000);
  const body = renderTemplateBody(tpl.body, {
    today: fmtDate(o.approvedAt ?? new Date()), candidate_name: b.cand.name, role_title: terms.jobTitle, department: b.dep.name, company_name: COMPANY_NAME, location: req?.location || "our office",
    start_date: o.startDate ? fmtDate(o.startDate) : "to be confirmed", probation_months: String(terms.probationMonths ?? "—"), notice_period_days: String(terms.noticePeriodDays ?? "—"),
    annual_ctc: fmtINR(terms.annualCtcPaise), pay_table: terms.pay.map((p) => `  ${p.label}: ${fmtINR(p.monthlyPaise)} per month`).join("\n"), perks, offer_expiry: fmtDate(expiry),
  });
  return { body, templateVersion: tpl.version, expiry, candidateName: b.cand.name };
}

async function newLink(tx: Tx, o: { id: string; version: number }, days: number) {
  await revokeLinks(tx, o.id);
  const token = randomToken(24);
  await tx.insert(schema.offerLinks).values({ id: newId("ofl"), offerId: o.id, offerVersion: o.version, tokenHash: sha256(token), expiresAt: new Date(Date.now() + days * 86400_000) });
  return token;
}

/** Generate the PDF from the approved version, create a secure link and tell the candidate. Also used to resend. */
export async function sendOffer(ctx: TeamContext, offerId: string) {
  const { o, app } = await loadOffer(offerId);
  authorize(ctx, "offer", "send", await applicationFacts(app));
  if (!["approved", "sent"].includes(o.status)) throw new HiringError("Only an approved offer can be sent.", "prerequisite");
  const terms = termsOf(o);
  if (termsHash(terms) !== o.termsHash) throw new HiringError("The offer no longer matches the approved terms. It needs approval again.", "prerequisite");
  const s = await hiringSettings();
  const resend = o.status === "sent";
  let pdfFileId = o.pdfFileId, expiresAt = o.expiresAt;
  if (!resend || !pdfFileId) {
    const letter = await letterFor(o, terms, s.offerValidDays);
    const pdf = await renderLetterPdf({ title: `Offer — ${letter.candidateName}`, body: letter.body, footer: `Offer version ${o.version} · terms ${o.termsHash!.slice(0, 12)}` });
    pdfFileId = (await saveTeamFile({ ownerType: "offer", ownerId: o.id, kind: "offer_pdf", file: { name: `offer-v${o.version}.pdf`, buffer: pdf }, uploadedBy: ctx.userId })).id;
    expiresAt = letter.expiry;
  }
  const db = await getDb();
  let token = "";
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    if (!resend) await move(tx, { record: "offer", id: offerId, event: "send", actor: { id: ctx.userId, kind: "staff" }, applicationId: app.id, candidateVisible: true, patch: { pdfFileId, expiresAt, sentAt: new Date() } });
    else await timeline(tx, { applicationId: app.id, recordType: "offer", recordId: offerId, event: "offer_resent", actor: { id: ctx.userId, kind: "staff" } });
    token = await newLink(tx, o, s.offerLinkDays);
    await teamAudit({ actorUserId: ctx.userId, action: resend ? "offer.resend" : "offer.link_created", targetType: "offer", targetId: offerId, details: { version: o.version } }, tx);
  });
  const link = `${appUrl()}/candidate/offer/${token}/`;
  await tellCandidate(app.id, `offer.sent:${offerId}:${sha256(token).slice(0, 12)}`, "offer_sent", { offer_link: link, offer_expiry: fmtDate(expiresAt) });
  await kickAutomation();
  return { link };
}

export async function revokeOffer(ctx: TeamContext, offerId: string, reason: string) {
  if (!reason.trim()) throw new HiringError("Please give a reason.", "prerequisite");
  const { app } = await loadOffer(offerId);
  authorize(ctx, "offer", "revoke", await applicationFacts(app));
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await move(tx, { record: "offer", id: offerId, event: "revoke", actor: { id: ctx.userId, kind: "staff" }, applicationId: app.id, reason });
    await revokeLinks(tx, offerId);
    await tx.update(schema.approvals).set({ status: "cancelled", reason: "Offer revoked", decidedAt: new Date() }).where(and(eq(schema.approvals.recordType, "offer"), eq(schema.approvals.recordId, offerId), eq(schema.approvals.status, "pending")));
  });
}

// ------------------------------------------------------------------ staff reading (salary is a protected field)

/** Offers of an application WITHOUT pay. Pay is added only by revealPay(). */
export async function offersForApplication(ctx: TeamContext, app: { id: string; departmentId: string; assignedTo: string | null }) {
  if (!can(ctx, "offer", "view", await applicationFacts(app))) return null;
  const db = await getDb();
  const list = await db.select().from(schema.offers).where(eq(schema.offers.applicationId, app.id)).orderBy(desc(schema.offers.version));
  const sigs = list.length ? await db.select().from(schema.signatures).where(inArray(schema.signatures.offerId, list.map((l) => l.id))) : [];
  return list.map(({ payEnc: _p, annualCtcPaiseEnc: _c, ...rest }) => ({ ...rest, signature: sigs.find((s) => s.offerId === rest.id && s.offerVersion === rest.version) ?? null }));
}

/** Salary figures: only with the explicit field grant, only after the second sign-in step, and every view is logged. */
export async function revealPay(ctx: TeamContext, offerId: string): Promise<{ pay: PayLine[]; annualCtcPaise: number }> {
  const { o, app } = await loadOffer(offerId);
  authorize(ctx, "offer", "view", await applicationFacts(app));
  if (!canSeeField(ctx, "salary")) throw new Forbidden("offer", "view", "You do not have permission to see salary details.");
  await requireStepUp(ctx);
  await logSensitiveView(ctx, "salary", "offer", offerId);
  const t = termsOf(o);
  return { pay: t.pay, annualCtcPaise: t.annualCtcPaise };
}

// ------------------------------------------------------------------ candidate side: link, accept, decline, signature

export async function offerByToken(token: string) {
  const db = await getDb();
  const [row] = await db.select({ l: schema.offerLinks, o: schema.offers }).from(schema.offerLinks).innerJoin(schema.offers, eq(schema.offers.id, schema.offerLinks.offerId)).where(eq(schema.offerLinks.tokenHash, sha256(token)));
  if (!row) return { state: "invalid" as const };
  if (row.l.status === "revoked" || row.o.status === "revoked" || row.l.offerVersion !== row.o.version) return { state: "replaced" as const };
  if (row.l.expiresAt < new Date() || row.o.status === "expired" || (row.o.expiresAt && row.o.expiresAt < new Date() && row.o.status === "sent")) return { state: "expired" as const };
  const terms = termsOf(row.o);
  const [sig] = await db.select().from(schema.signatures).where(and(eq(schema.signatures.offerId, row.o.id), eq(schema.signatures.offerVersion, row.o.version)));
  const b = await applicationBundle(row.o.applicationId);
  return { state: "ok" as const, offer: { id: row.o.id, version: row.o.version, status: row.o.status, jobTitle: row.o.jobTitle, startDate: row.o.startDate, expiresAt: row.o.expiresAt, probationMonths: row.o.probationMonths, noticePeriodDays: row.o.noticePeriodDays, pdfFileId: row.o.pdfFileId, applicationId: row.o.applicationId },
    terms, signature: sig ? { status: sig.status, simulated: sig.simulated, provider: sig.provider, providerRef: sig.providerRef, documentSha256: sig.documentSha256 } : null, candidateName: b.cand.name, candidateUserId: b.cand.userId, linkId: row.l.id };
}

export async function respondToOffer(token: string, response: "accept" | "decline", reason = "") {
  const v = await offerByToken(token);
  if (v.state !== "ok") throw new HiringError(v.state === "expired" ? "This offer has expired. Please contact HR." : "This link is no longer valid. Please use the newest link we sent you.", "prerequisite");
  if (v.offer.status !== "sent") throw new HiringError("You have already responded to this offer.", "prerequisite");
  const db = await getDb();
  const b = await applicationBundle(v.offer.applicationId);
  const actor = { id: b.cand.userId, kind: "candidate" as const };
  if (response === "decline") {
    await db.transaction(async (txx) => {
      const tx = txx as unknown as Tx;
      await move(tx, { record: "offer", id: v.offer.id, event: "decline", actor, applicationId: v.offer.applicationId, candidateVisible: true, patch: { respondedAt: new Date(), declineReason: reason.trim().slice(0, 500) || null } });
      await tx.update(schema.offerLinks).set({ status: "used" }).where(eq(schema.offerLinks.id, v.linkId));
    });
    return;
  }
  const [file] = v.offer.pdfFileId ? [await fileMeta(v.offer.pdfFileId)] : [null];
  if (!file) throw new HiringError("The offer document is missing. Please contact HR.", "prerequisite");
  const provider = esignProvider();
  const { providerRef } = await provider.createRequest({ offerId: v.offer.id, offerVersion: v.offer.version, documentSha256: file.sha256, signerName: b.cand.name, signerEmail: b.cand.email });
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await move(tx, { record: "offer", id: v.offer.id, event: "accept", actor, applicationId: v.offer.applicationId, candidateVisible: true, patch: { respondedAt: new Date() } });
    await tx.insert(schema.signatures).values({ id: newId("sig"), offerId: v.offer.id, offerVersion: v.offer.version, applicationId: v.offer.applicationId, provider: provider.name, providerRef, documentSha256: file.sha256, simulated: provider.simulated }).onConflictDoNothing();
    await timeline(tx, { applicationId: v.offer.applicationId, recordType: "signature", recordId: v.offer.id, event: "signature_requested", actor: { id: null, kind: "system" }, candidateVisible: true, simulated: provider.simulated });
  });
}

/**
 * Process a VERIFIED provider callback. Idempotent: the provider's event id is unique, so a repeated callback changes
 * nothing. The signed document's hash must equal the approved offer version's document.
 */
export async function processSignatureEvent(cb: ESignCallback, opts: { simulated?: boolean } = {}): Promise<"processed" | "duplicate" | "unknown" | "mismatch"> {
  const db = await getDb();
  const [sig] = await db.select().from(schema.signatures).where(eq(schema.signatures.providerRef, cb.providerRef));
  if (!sig) return "unknown";
  if (cb.documentSha256 !== sig.documentSha256) {
    await teamAudit({ actorUserId: null, actorKind: "provider", action: "signature.hash_mismatch", targetType: "signature", targetId: sig.id, details: { providerEventId: cb.providerEventId } });
    return "mismatch";
  }
  let dup = false;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const first = await tx.insert(schema.signatureEvents).values({ id: newId("sge"), signatureId: sig.id, providerEventId: cb.providerEventId, event: cb.event, payloadRedacted: { event: cb.event } }).onConflictDoNothing().returning({ id: schema.signatureEvents.id });
    if (!first.length) { dup = true; return; }
    const event = cb.event === "signed" ? "sign" : cb.event === "declined" ? "decline" : "expire";
    await move(tx, { record: "signature", id: sig.id, event, actor: { id: null, kind: "provider" }, applicationId: sig.applicationId, candidateVisible: true, simulated: opts.simulated ?? sig.simulated, patch: cb.event === "signed" ? { signedAt: new Date() } : {} });
    if (cb.event === "signed") {
      // the offer is signed: ask for the joining documents (one "requested" row per active requirement)
      const reqs = await tx.select().from(schema.kycRequirements).where(eq(schema.kycRequirements.active, true));
      const [o] = await tx.select({ t: schema.offers.templateType }).from(schema.offers).where(eq(schema.offers.id, sig.offerId));
      for (const r of reqs) {
        const types = (r.employmentTypes as string[]) ?? [];
        if (types.length && o && !types.includes(o.t)) continue;
        await tx.insert(schema.kycSubmissions).values({ id: newId("kyc"), applicationId: sig.applicationId, requirementId: r.id, attempt: 1 }).onConflictDoNothing();
      }
    }
  });
  if (dup) return "duplicate";
  if (cb.event === "signed") await tellCandidate(sig.applicationId, `signature.signed:${sig.id}`, "kyc_requested");
  await kickAutomation();
  return "processed";
}

/** Development / demo only: the candidate presses a clearly labelled "Simulate signature" button. Goes through the same verified path. */
export async function simulateSignature(token: string) {
  const provider = esignProvider();
  if (!provider.simulated) throw new HiringError("Simulation is only available with the mock provider.");
  const v = await offerByToken(token);
  if (v.state !== "ok" || !v.signature?.providerRef) throw new HiringError("Accept the offer first.", "prerequisite");
  const { rawBody, signature } = buildMockCallback({ providerRef: v.signature.providerRef, event: "signed", documentSha256: v.signature.documentSha256 });
  const cb = provider.verifyCallback(rawBody, signature);
  if (!cb) throw new HiringError("Simulated callback failed verification.");
  return processSignatureEvent(cb, { simulated: true });
}

/** Offers past their expiry with no response (called by the automation engine). */
export async function expireOffers(now = new Date()): Promise<number> {
  const db = await getDb();
  const due = await db.select().from(schema.offers).where(and(eq(schema.offers.status, "sent"), lt(schema.offers.expiresAt, now)));
  for (const o of due) {
    await db.transaction(async (txx) => {
      const tx = txx as unknown as Tx;
      await move(tx, { record: "offer", id: o.id, event: "expire", actor: { id: null, kind: "system" }, applicationId: o.applicationId, candidateVisible: true });
      await tx.update(schema.offerLinks).set({ status: "expired" }).where(and(eq(schema.offerLinks.offerId, o.id), eq(schema.offerLinks.status, "active")));
    }).catch(() => undefined); // someone responded at the same moment: nothing to expire
  }
  return due.length;
}

/** Perks that may be put on an offer (the approved catalogue only). */
export async function perkOptions() {
  const db = await getDb();
  return db.select().from(schema.perkCatalogue).where(eq(schema.perkCatalogue.active, true));
}

/** Offers the person may see (Offers page). Never includes pay. */
export async function listOffers(ctx: TeamContext, f: { status?: string } = {}) {
  const sc = listScope(ctx, "offer");
  if (sc.none || (!sc.all && !sc.departmentIds.length)) return [];
  const db = await getDb();
  const rows = await db.select({ o: schema.offers, app: schema.applications, cand: schema.candidates }).from(schema.offers)
    .innerJoin(schema.applications, eq(schema.applications.id, schema.offers.applicationId)).innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
    .where(and(sc.all ? undefined : inArray(schema.offers.departmentId, sc.departmentIds), f.status ? eq(schema.offers.status, f.status) : undefined)).orderBy(desc(schema.offers.updatedAt)).limit(300);
  return rows.map(({ o: { payEnc: _p, annualCtcPaiseEnc: _c, ...o }, app, cand }) => ({ o, app: { id: app.id, referenceId: app.referenceId }, candidateName: cand.name }));
}
