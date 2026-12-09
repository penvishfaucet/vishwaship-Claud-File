"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { ZodError } from "zod";
import { createSession, destroySession, readSession } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { verifyOtp } from "@/server/otp";
import { rateLimit } from "@/server/security/rate-limit";
import { TransitionError } from "@/lib/team/transitions";
import { clearPendingContact, setPendingContact } from "./candidate-pending";
import { fileMeta, issueFileLink } from "./files";
import { applyToVacancy, candidateOwnsApplication, candidateReply, CODE_PURPOSE, normEmail, normMobile, requestCandidateCode, withdrawApplication } from "./hiring/applications";
import { HiringError } from "./hiring/core";
import { acceptPolicy, REQUIRED_POLICIES } from "./hiring/joining";
import { submitKycDocument } from "./hiring/kyc";
import { offerByToken, respondToOffer, simulateSignature } from "./hiring/offers";
import { resolveTemplate } from "./notifications";
import { portalSwitchOn } from "./session";
import { deliveryMode } from "./settings";

/** Candidate-side form actions. A candidate can only ever act on their own application (checked in every service). */
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const plain = (e: unknown) => (e instanceof ZodError ? e.issues[0]?.message ?? "Please check the form." : e instanceof HiringError || e instanceof TransitionError ? e.message : null);
const msg = (path: string, key: "ok" | "err", m: string) => `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(m)}`;
async function ip() { const h = await headers(); return (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown"; }
async function on() { if (!(await portalSwitchOn())) redirect("/"); }
async function me() { await on(); const s = await readSession("candidate"); if (!s) redirect("/candidate/login/"); return s; }
function fail(e: unknown, back: string): string { const m = plain(e); if (!m) console.error("[candidate action]", e); return msg(back, "err", m ?? "Something went wrong and nothing was changed. Please try again."); }

/** Step 1 of applying / signing in: send a 6-digit code to the email or mobile. */
export async function candidateCodeAction(fd: FormData) {
  await on();
  const b0 = str(fd, "back").split("?")[0];
  const back = /^\/(apply|candidate)\/[A-Za-z0-9_\-/]*$/.test(b0) ? b0 : "/candidate/login/";
  const r = await requestCandidateCode(str(fd, "target"), await ip());
  if (!r.ok) redirect(msg(back, "err", r.message));
  await setPendingContact({ target: r.target, sim: r.simulatedCode ?? undefined });
  redirect(`${back}?sent=1`);
}

export async function applyAction(fd: FormData) {
  await on();
  const token = str(fd, "token"), back = `/apply/${token}/`;
  let to: string;
  try {
    const cv = fd.get("cv");
    const out = await applyToVacancy(token, { ...Object.fromEntries(fd), privacyAck: fd.get("privacyAck") === "on" }, cv instanceof File && cv.size > 0 ? cv : null, await ip());
    const h = await headers();
    await createSession(out.userId, "candidate", { ip: await ip(), ua: h.get("user-agent") ?? undefined });
    await clearPendingContact();
    to = msg("/candidate/", "ok", out.duplicate ? `You have already applied for this role. Your reference is ${out.referenceId}.` : `Application received. Your reference is ${out.referenceId}. We have sent you a confirmation.`);
  } catch (e) { to = fail(e, `${back}?sent=1`); }
  redirect(to);
}

/** Returning candidate: sign in with a code sent to the verified contact. The answer never says whether an account exists. */
export async function candidateLoginAction(fd: FormData) {
  await on();
  const raw = str(fd, "target");
  const target = raw.includes("@") ? normEmail(raw) : normMobile(raw);
  const rl = await rateLimit(`cand:login:${await ip()}`, 10, 900);
  let to = msg("/candidate/login/?sent=1", "err", "That code is not right or has expired. Request a new one.");
  if (rl.ok) {
    const v = await verifyOtp(target, CODE_PURPOSE, str(fd, "code"));
    if (v.ok) {
      const db = await getDb();
      const [u] = await db.select().from(schema.users).where(and(eq(schema.users.kind, "candidate"), target.includes("@") ? eq(schema.users.email, target) : eq(schema.users.mobile, target), eq(schema.users.active, true)));
      if (u) { const h = await headers(); await createSession(u.id, "candidate", { ip: await ip(), ua: h.get("user-agent") ?? undefined }); await clearPendingContact(); to = "/candidate/"; }
      else to = msg("/candidate/login/", "err", "We could not find an application for this contact. Please use the application link you were given.");
    }
  }
  redirect(to);
}
export async function candidateLogoutAction() { await destroySession("candidate"); (await cookies()).delete("vs_cd"); redirect("/candidate/login/"); }

export async function withdrawAction(fd: FormData) {
  const s = await me();
  let to = msg("/candidate/", "ok", "Your application has been withdrawn.");
  try { if (fd.get("confirm") !== "on") throw new HiringError("Tick the box to confirm you want to withdraw."); await withdrawApplication(s.userId, str(fd, "id")); } catch (e) { to = fail(e, "/candidate/"); }
  redirect(to);
}
export async function replyAction(fd: FormData) {
  const s = await me();
  let to = msg("/candidate/", "ok", "Thank you. Your reply has been sent to HR.");
  try { await candidateReply(s.userId, str(fd, "id"), str(fd, "reply")); } catch (e) { to = fail(e, "/candidate/"); }
  redirect(to);
}
export async function kycUploadAction(fd: FormData) {
  const s = await me();
  let to = msg("/candidate/", "ok", "Document uploaded. HR will check it and tell you if anything else is needed.");
  try {
    const f = fd.get("file");
    if (!(f instanceof File) || !f.size) throw new HiringError("Choose a file to upload (PDF, JPG or PNG, up to 5 MB).");
    await submitKycDocument(s.userId, str(fd, "id"), str(fd, "requirementId"), f, { last4: str(fd, "last4"), reuploadReason: str(fd, "reuploadReason") });
  } catch (e) { to = fail(e, "/candidate/"); }
  redirect(to);
}
export async function policyAcceptAction(fd: FormData) {
  const s = await me();
  let to = msg("/candidate/", "ok", "Thank you. Your acceptance has been recorded.");
  try {
    const app = await candidateOwnsApplication(s.userId, str(fd, "id"));
    if (!app) throw new HiringError("Application not found.", "not_found");
    if (fd.get("agree") !== "on") throw new HiringError("Tick the box to accept.");
    for (const key of REQUIRED_POLICIES) { const t = await resolveTemplate(key, "document"); await acceptPolicy(app.id, key, t?.version ?? 0, await ip()); }
  } catch (e) { to = fail(e, "/candidate/"); }
  redirect(to);
}

export async function offerRespondAction(fd: FormData) {
  await on();
  const token = str(fd, "token"), back = `/candidate/offer/${token}/`, response = str(fd, "response") === "decline" ? "decline" : "accept";
  let to = msg(back, "ok", response === "accept" ? "You accepted the offer. One more step: sign it below." : "You declined the offer. Thank you for letting us know.");
  try { if (response === "accept" && fd.get("agree") !== "on") throw new HiringError("Tick the box to confirm you have read the offer."); await respondToOffer(token, response, str(fd, "reason")); } catch (e) { to = fail(e, back); }
  redirect(to);
}
/** Practice mode only: plays the e-sign provider's "signed" callback through the same verified path a real provider would use. */
export async function offerSimulateSignAction(fd: FormData) {
  await on();
  const token = str(fd, "token"), back = `/candidate/offer/${token}/`;
  let to = msg(back, "ok", "Signed (simulated). Next: upload your joining documents in your portal.");
  try { if ((await deliveryMode()) !== "mock") throw new HiringError("Simulated signing is only available in practice mode."); await simulateSignature(token); } catch (e) { to = fail(e, back); }
  redirect(to);
}
/** Open the offer PDF from the secure link. The link itself is the proof of who is asking; the file link is short-lived. */
export async function offerPdfAction(fd: FormData) {
  await on();
  const token = str(fd, "token");
  const v = await offerByToken(token);
  if (v.state !== "ok" || !v.offer.pdfFileId || !v.candidateUserId) redirect(`/candidate/offer/${token}/`);
  const s = await readSession("candidate");
  if (!s || s.userId !== v.candidateUserId) redirect(msg("/candidate/login/", "err", "Please sign in to open the document."));
  if (!(await fileMeta(v.offer.pdfFileId))) redirect(`/candidate/offer/${token}/`);
  redirect(await issueFileLink({ fileId: v.offer.pdfFileId, viewerId: s.userId, viewerKind: "candidate", purpose: "offer_view" }));
}
