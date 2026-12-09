"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { TransitionError } from "@/lib/team/transitions";
import { ApprovalError, decideApproval } from "./approvals";
import { teamAudit } from "./audit";
import { authorize, Forbidden, StepUpRequired, type TeamContext } from "./authz";
import { kickAutomation, retryRun, setRule } from "./automation";
import "./work/leave"; // registers what a leave approval does
import "./work/staffing"; // registers what a transfer approval does
import "./dept/hr"; // exits
import "./dept/marketing"; // creatives and campaign budgets
import "./dept/sales"; // rate exceptions
import "./dept/finance"; // payroll release, expenses and bills
import { issueFileLink } from "./files";
import { addCandidateByHr, addNote, applicationAction, assignApplication, getApplication } from "./hiring/applications";
import { HiringError } from "./hiring/core";
import { interviewOutcome, recordDecision, rescheduleInterview, scheduleInterview, submitScorecard } from "./hiring/interviews";
import { activateEmployee, joiningException } from "./hiring/joining";
import { kycFileLink, reviewKycDocument } from "./hiring/kyc";
import { revokeOffer, saveOffer, sendOffer, submitOffer } from "./hiring/offers";
import { changeVacancy, closeRequisition, publishVacancy, saveRequisition, submitRequisition } from "./hiring/requisitions";
import { retryNotification } from "./notifications";
import { appointManager, assignRole, delegate, grantField, OrgError, revokeField, revokeRole, saveTemplateVersion, setRolePermission, setSuspended, syncExistingStaff } from "./org";
import { PREVIEW_COOKIE, requireTeam } from "./session";
import { hiringSettings, saveTeamSetting } from "./settings";
import { sendStepUpCode, verifyStepUp } from "./stepup";

/**
 * Every button in the team portal posts to one of these. Each one: checks the signed-in person on the server, calls
 * the service (which checks the permission on the record), then returns to the page with a plain message.
 */
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const safeBack = (fd: FormData, fallback = "/team/") => { const b = str(fd, "back"); return b.startsWith("/team/") && !b.includes("//") ? b : fallback; };
const withMsg = (path: string, key: "ok" | "err", msg: string) => { const [base, hash] = path.split("#"); const u = new URL(base, "http://x"); u.searchParams.delete("ok"); u.searchParams.delete("err"); u.searchParams.set(key, msg); return `${u.pathname}${u.search}${hash ? `#${hash}` : ""}`; };

function plain(e: unknown): string | null {
  if (e instanceof ZodError) return e.issues[0]?.message ?? "Please check the form.";
  if (e instanceof HiringError || e instanceof TransitionError || e instanceof OrgError || e instanceof ApprovalError || e instanceof Forbidden) return e.message;
  return null;
}
async function run(fd: FormData, ok: string, fn: (ctx: TeamContext) => Promise<string | void>, fallback?: string): Promise<never> {
  const ctx = await requireTeam();
  const back = safeBack(fd, fallback);
  let to: string;
  try {
    const custom = await fn(ctx);
    to = custom && custom.startsWith("/") ? custom : withMsg(back, "ok", custom || ok);
  } catch (e) {
    if (e instanceof StepUpRequired) to = `/team/confirm/?next=${encodeURIComponent(back)}`;
    else {
      const msg = plain(e);
      if (!msg) { console.error("[team action]", e); to = withMsg(back, "err", "Something went wrong and nothing was changed. Please try again."); }
      else to = withMsg(back, "err", msg);
    }
  }
  redirect(to);
}

// ---------- openings ----------
export async function reqSaveAction(fd: FormData) {
  const id = str(fd, "id") || undefined;
  return run(fd, "Saved as a draft.", async (ctx) => {
    const saved = await saveRequisition(ctx, Object.fromEntries(fd), id);
    if (str(fd, "then") === "submit") { await submitRequisition(ctx, saved); return withMsg(`/team/openings/${saved}/`, "ok", "Sent for headcount approval. The Super Admin decides next."); }
    return withMsg(`/team/openings/${saved}/`, "ok", "Saved as a draft. Send it for approval when it is ready.");
  }, "/team/openings/");
}
export async function reqSubmitAction(fd: FormData) { return run(fd, "Sent for headcount approval. The Super Admin decides next.", (ctx) => submitRequisition(ctx, str(fd, "id")).then(() => undefined)); }
export async function reqPublishAction(fd: FormData) { return run(fd, "Published. Share the application link with candidates.", (ctx) => publishVacancy(ctx, str(fd, "id")).then(() => undefined)); }
export async function vacChangeAction(fd: FormData) { return run(fd, "Updated.", (ctx) => changeVacancy(ctx, str(fd, "id"), str(fd, "event") as "pause" | "resume" | "close").then(() => undefined)); }
export async function reqCloseAction(fd: FormData) { return run(fd, "Closed.", (ctx) => closeRequisition(ctx, str(fd, "id"), str(fd, "reason")).then(() => undefined)); }

// ---------- candidates ----------
export async function candAddAction(fd: FormData) {
  return run(fd, "Candidate added.", async (ctx) => { await addCandidateByHr(ctx, { vacancyId: str(fd, "vacancyId"), name: str(fd, "name"), email: str(fd, "email") || undefined, mobile: str(fd, "mobile") || undefined, note: str(fd, "note") || undefined }); });
}
export async function appActionAction(fd: FormData) {
  const event = str(fd, "event") as Parameters<typeof applicationAction>[2];
  const done: Record<string, string> = { start_screening: "Moved to screening.", shortlist: "Shortlisted. The candidate has been told.", hold: "Put on hold.", resume: "Back in screening.", request_info: "Request sent to the candidate.", info_received: "Marked as received.", reject: "Declined. The candidate has been told politely." };
  return run(fd, done[event] ?? "Updated.", (ctx) => applicationAction(ctx, str(fd, "id"), event, { reason: str(fd, "reason"), message: str(fd, "message") }).then(() => undefined));
}
export async function appBulkAction(fd: FormData) {
  const ids = fd.getAll("ids").map(String).filter(Boolean).slice(0, 200);
  const event = str(fd, "event") as "start_screening" | "shortlist" | "hold" | "reject";
  return run(fd, "", async (ctx) => {
    if (!ids.length) throw new HiringError("Tick at least one candidate first.");
    if (!["start_screening", "shortlist", "hold", "reject"].includes(event)) throw new HiringError("Choose an action.");
    if (event === "reject" && !str(fd, "reason")) throw new HiringError("Give an internal reason for declining.");
    let ok = 0; const failed: string[] = [];
    for (const id of ids) { try { await applicationAction(ctx, id, event, { reason: str(fd, "reason") }); ok++; } catch (e) { const m = plain(e); if (!m) throw e; failed.push(m); } }
    return failed.length ? `${ok} updated, ${failed.length} skipped (${failed[0]})` : `${ok} candidate(s) updated.`;
  });
}
export async function appAssignAction(fd: FormData) { return run(fd, "Owner updated.", (ctx) => assignApplication(ctx, str(fd, "id"), str(fd, "userId") || null).then(() => undefined)); }
export async function noteAddAction(fd: FormData) { return run(fd, "Note added. Candidates never see notes.", (ctx) => addNote(ctx, str(fd, "id"), str(fd, "body")).then(() => undefined)); }
export async function cvOpenAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const row = await getApplication(ctx, str(fd, "id"));
    if (!row?.app.cvFileId) throw new HiringError("No CV was uploaded.", "not_found");
    return issueFileLink({ fileId: row.app.cvFileId, viewerId: ctx.userId, viewerKind: "staff", purpose: "cv_review" });
  });
}

// ---------- interviews ----------
export async function intScheduleAction(fd: FormData) {
  return run(fd, "Interview scheduled. The candidate and the panel have been told.", async (ctx) => { await scheduleInterview(ctx, str(fd, "id"), { ...Object.fromEntries(fd), panel: fd.getAll("panel").map(String).filter(Boolean) }); });
}
export async function intRescheduleAction(fd: FormData) {
  return run(fd, "Interview moved. Everyone has been told the new time.", (ctx) => rescheduleInterview(ctx, str(fd, "id"), { startsAt: str(fd, "startsAt"), durationMinutes: Number(str(fd, "durationMinutes")) || undefined, reason: str(fd, "reason"), meetingLink: str(fd, "meetingLink") || undefined }).then(() => undefined));
}
export async function intOutcomeAction(fd: FormData) { return run(fd, "Updated.", (ctx) => interviewOutcome(ctx, str(fd, "id"), str(fd, "event") as "complete" | "no_show" | "cancel", str(fd, "reason"))); }
export async function scorecardAction(fd: FormData) {
  return run(fd, "Scorecard submitted. Thank you.", async (ctx) => {
    const ratings = [...fd.keys()].filter((k) => k.startsWith("score:")).map((k) => ({ key: k.slice(6), score: Number(fd.get(k)), note: str(fd, `note:${k.slice(6)}`) }));
    await submitScorecard(ctx, str(fd, "id"), { ratings, recommendation: str(fd, "recommendation"), comments: str(fd, "comments") });
  });
}
export async function decisionAction(fd: FormData) { return run(fd, "Decision recorded.", (ctx) => recordDecision(ctx, str(fd, "id"), str(fd, "decision") as "recommend" | "hold", str(fd, "summary")).then(() => undefined)); }

// ---------- offers ----------
export async function offerSaveAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const labels = fd.getAll("payLabel").map(String), amounts = fd.getAll("payMonthly").map(String);
    const pay = labels.map((label, i) => ({ label: label.trim(), monthly: (amounts[i] ?? "").trim() })).filter((p) => p.label && p.monthly);
    const offerId = await saveOffer(ctx, str(fd, "id"), { ...Object.fromEntries(fd), pay, perks: fd.getAll("perks").map(String) });
    if (str(fd, "then") === "submit") { await submitOffer(ctx, offerId); return "Offer sent for approval. The Super Admin decides next."; }
    return "Offer saved as a draft. Send it for approval when it is ready.";
  });
}
export async function offerSubmitAction(fd: FormData) { return run(fd, "Offer sent for approval. The Super Admin decides next.", (ctx) => submitOffer(ctx, str(fd, "id")).then(() => undefined)); }
export async function offerSendAction(fd: FormData) { return run(fd, "Offer sent to the candidate with a secure link.", (ctx) => sendOffer(ctx, str(fd, "id")).then(() => undefined)); }
export async function offerRevokeAction(fd: FormData) { return run(fd, "Offer withdrawn. Its link no longer works.", (ctx) => revokeOffer(ctx, str(fd, "id"), str(fd, "reason")).then(() => undefined)); }

// ---------- documents and joining ----------
export async function kycReviewAction(fd: FormData) {
  const event = str(fd, "event") as "verify" | "needs_correction" | "reject" | "reopen";
  return run(fd, event === "verify" ? "Document verified." : "Updated. The candidate has been told what to do.", (ctx) => reviewKycDocument(ctx, str(fd, "id"), event, str(fd, "reason")));
}
export async function kycOpenAction(fd: FormData) { return run(fd, "", (ctx) => kycFileLink(ctx, str(fd, "id"))); }
export async function joinActivateAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const r = await activateEmployee(ctx, str(fd, "id"), { startDate: str(fd, "startDate") || undefined, managerUserId: str(fd, "managerUserId") || null, confirm: fd.get("confirm") === "on" });
    return r.already ? `Already active as ${r.employeeCode}. Nothing was created twice.` : `Activated as ${r.employeeCode}.${r.setupLink ? ` Give them this one-time link to set a password: ${r.setupLink}` : ""}`;
  });
}
export async function joinExceptionAction(fd: FormData) { return run(fd, "Updated.", (ctx) => joiningException(ctx, str(fd, "id"), str(fd, "event") as "defer" | "no_show", { reason: str(fd, "reason"), newDate: str(fd, "newDate") || undefined })); }

// ---------- approvals ----------
export async function approvalDecideAction(fd: FormData) {
  const decision = str(fd, "decision") as "approved" | "changes_requested" | "rejected";
  const done = { approved: "Approved.", changes_requested: "Sent back for changes.", rejected: "Rejected." }[decision] ?? "Updated.";
  return run(fd, done, (ctx) => decideApproval(ctx, str(fd, "id"), decision, str(fd, "reason") || null).then(() => kickAutomation()), "/team/approvals/");
}

// ---------- second step ----------
export async function stepUpSendAction(fd: FormData) {
  const ctx = await requireTeam();
  const next = safeBack({ get: () => str(fd, "next") } as unknown as FormData);
  const r = await sendStepUpCode(ctx);
  const q = new URLSearchParams({ next });
  if (!r.ok) q.set("err", r.message); else { q.set("sent", "1"); if (r.simulatedCode) q.set("sim", r.simulatedCode); }
  redirect(`/team/confirm/?${q}`);
}
export async function stepUpVerifyAction(fd: FormData) {
  const ctx = await requireTeam();
  const next = safeBack({ get: () => str(fd, "next") } as unknown as FormData);
  const r = await verifyStepUp(ctx, str(fd, "code"));
  redirect(r.ok ? withMsg(next, "ok", "Confirmed. Please repeat what you were doing — it will go through now.") : `/team/confirm/?${new URLSearchParams({ next, err: r.message, sent: "1" })}`);
}

// ---------- admin ----------
export async function roleAssignAction(fd: FormData) { return run(fd, "Role given.", (ctx) => assignRole(ctx, { userId: str(fd, "userId"), roleKey: str(fd, "roleKey"), departmentId: str(fd, "departmentId") || null, reason: str(fd, "reason") })); }
export async function roleRevokeAction(fd: FormData) { return run(fd, "Role removed.", (ctx) => revokeRole(ctx, str(fd, "id"), str(fd, "reason"))); }
export async function managerAppointAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await appointManager(ctx, { departmentId: str(fd, "departmentId"), userId: str(fd, "userId"), reason: str(fd, "reason") }); return r.replaced ? `Manager replaced. ${r.approvalsMoved} pending approval(s) and ${r.reportsMoved} team member(s) moved to the new manager; the previous manager's rights ended at once.` : "Manager appointed."; });
}
export async function suspendAction(fd: FormData) { const on = str(fd, "suspended") === "1"; return run(fd, on ? "Suspended. They are signed out everywhere." : "Access restored.", (ctx) => setSuspended(ctx, str(fd, "userId"), on, str(fd, "reason"))); }
export async function fieldGrantAction(fd: FormData) { return run(fd, "Access given.", (ctx) => grantField(ctx, { userId: str(fd, "userId"), field: str(fd, "field"), reason: str(fd, "reason"), days: Number(str(fd, "days")) || null })); }
export async function fieldRevokeAction(fd: FormData) { return run(fd, "Access removed.", (ctx) => revokeField(ctx, str(fd, "id"), str(fd, "reason"))); }
export async function matrixSetAction(fd: FormData) { return run(fd, "Permission updated.", (ctx) => setRolePermission(ctx, { roleKey: str(fd, "roleKey"), resource: str(fd, "resource"), action: str(fd, "action"), scope: str(fd, "scope"), reason: str(fd, "reason") })); }
export async function staffSyncAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await syncExistingStaff(ctx); return `${r.added} existing staff member(s) added to the portal; ${r.skipped} already set up.`; }); }
export async function delegateAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await delegate(ctx, { fromUserId: str(fd, "fromUserId"), toUserId: str(fd, "toUserId"), reason: str(fd, "reason"), days: Number(str(fd, "days")) || null, moveNow: fd.get("moveNow") === "on" }); return `Delegation saved. ${r.moved} pending approval(s) moved now.`; }); }
export async function ruleSetAction(fd: FormData) {
  return run(fd, "Rule updated.", async (ctx) => {
    authorize(ctx, "automation", "edit");
    const patch: Record<string, unknown> = {};
    for (const k of fd.keys()) if (k.startsWith("cfg:")) { const raw = str(fd, k); patch[k.slice(4)] = raw.includes(",") ? raw.split(",").map((x) => Number(x.trim())).filter((n) => n > 0) : Number(raw); }
    if (Object.values(patch).some((v) => (Array.isArray(v) ? !v.length : !Number.isFinite(v) || (v as number) <= 0))) throw new HiringError("Timings must be numbers above zero.");
    const r = await setRule(str(fd, "key"), { enabled: fd.has("enabledField") ? fd.get("enabled") === "on" : undefined, triggerConfig: Object.keys(patch).length ? patch : undefined }, ctx.userId);
    if (r) await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "automation.rule_changed", targetType: "automation_rule", targetId: str(fd, "key"), before: { enabled: r.before.enabled, triggerConfig: r.before.triggerConfig }, after: { enabled: r.after.enabled, triggerConfig: r.after.triggerConfig } });
  });
}
export async function runRetryAction(fd: FormData) { return run(fd, "", async (ctx) => { authorize(ctx, "automation", "edit"); return (await retryRun(str(fd, "id"))) === "retried" ? "Tried again. Check the result below." : "That run is not in a failed state."; }); }
export async function notifyRetryAction(fd: FormData) { return run(fd, "", async (ctx) => { authorize(ctx, "automation", "edit"); const r = await retryNotification(str(fd, "id")); return "done" in r && r.done ? "Sent." : "Still failing. It stays on this list."; }); }
export async function templateSaveAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await saveTemplateVersion(ctx, { key: str(fd, "key"), channel: str(fd, "channel"), subject: str(fd, "subject"), body: String(fd.get("body") ?? ""), markApproved: fd.get("markApproved") === "on" }); return r.status === "approved" ? `Version ${r.version} saved and in use.` : `Version ${r.version} saved. It stays "pending legal review" and is not used until the Super Admin approves it.`; });
}
export async function settingsSaveAction(fd: FormData) {
  return run(fd, "Settings saved.", async (ctx) => {
    authorize(ctx, "permission", "edit");
    const before = await hiringSettings();
    const n = (k: string, min: number, max: number) => { const v = Number(str(fd, k)); if (!Number.isInteger(v) || v < min || v > max) throw new HiringError(`"${k}" must be a whole number from ${min} to ${max}.`); return v; };
    const after = { offerValidDays: n("offerValidDays", 1, 60), offerLinkDays: n("offerLinkDays", 1, 60), approvalDueHours: n("approvalDueHours", 1, 720), candidateRetentionDays: n("candidateRetentionDays", 30, 3650) };
    await saveTeamSetting("team_hiring", after);
    await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "settings.hiring_changed", targetType: "settings", targetId: "team_hiring", before: { ...before }, after });
  });
}
/** Super Admin "preview as role": read-only view with that role's rights. */
export async function previewAction(fd: FormData) {
  const ctx = await requireTeam();
  const role = str(fd, "role");
  const jar = await cookies();
  if (!role) jar.delete(PREVIEW_COOKIE);
  else if (ctx.isSuperAdmin || ctx.preview) jar.set(PREVIEW_COOKIE, `${role}:${str(fd, "departmentId")}`, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 3600 });
  redirect("/team/");
}
