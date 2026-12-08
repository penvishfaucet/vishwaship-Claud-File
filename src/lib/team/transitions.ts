/**
 * The hiring transition table. This is the single source of truth for every stage change: the server refuses any
 * move that is not listed here (src/server/team/hiring/core.ts → move()), and docs/portal/hiring-transitions.md is
 * generated from it (scripts/team-transitions-doc.ts), so the document and the code cannot drift apart.
 */
import type { Action, Resource } from "./permissions";

export type RecordType = "requisition" | "vacancy" | "application" | "interview" | "offer" | "signature" | "kyc" | "employee";

export interface Transition {
  record: RecordType;
  from: string[];
  event: string;
  to: string;
  /** Who may do it, in plain words. */
  actor: string;
  /** Server permission checked before the move. null = candidate, provider or system (checked another way, see actor). */
  permission: [Resource, Action] | null;
  /** What must be true first. Each one is enforced in code next to the move. */
  prerequisites: string[];
  /** Template keys sent after the change is committed. */
  messages: string[];
  /** What to do when the step fails or was a mistake. */
  recovery: string;
}

export const TERMINAL: Record<RecordType, string[]> = {
  requisition: ["rejected", "closed"],
  vacancy: ["filled", "closed"],
  application: ["rejected", "withdrawn"],
  interview: ["completed", "cancelled"],
  offer: ["accepted", "declined", "expired", "revoked"],
  signature: ["signed", "declined", "expired"],
  kyc: ["verified", "rejected"],
  employee: ["active", "no_show", "exited"],
};

const OPEN_APPLICATION = ["received", "screening", "shortlisted", "on_hold", "info_requested", "interviewing", "selected"];

export const TRANSITIONS: Transition[] = [
  // ---------- requisition ----------
  { record: "requisition", from: ["draft", "changes_requested"], event: "submit", to: "submitted", actor: "Department Manager or HR Manager who raised it", permission: ["requisition", "edit"],
    prerequisites: ["Role title, headcount, employment type and reporting manager are filled", "Salary band minimum is not above the maximum"], messages: ["staff_action_needed"],
    recovery: "Fix the missing fields and submit again. Drafts are kept." },
  { record: "requisition", from: ["submitted"], event: "approve", to: "approved", actor: "Super Admin (headcount approval)", permission: ["requisition", "approve"],
    prerequisites: ["The approver is not the person who raised the request", "The request has not been edited since it was submitted"], messages: [],
    recovery: "If it was edited meanwhile, the approval is cancelled and a new one is requested automatically." },
  { record: "requisition", from: ["submitted"], event: "request_changes", to: "changes_requested", actor: "Super Admin", permission: ["requisition", "approve"],
    prerequisites: ["A reason is given"], messages: ["staff_action_needed"], recovery: "The requester edits and submits again." },
  { record: "requisition", from: ["submitted"], event: "reject", to: "rejected", actor: "Super Admin", permission: ["requisition", "reject"],
    prerequisites: ["A reason is given"], messages: ["staff_action_needed"], recovery: "Raise a new request; a rejected one is kept for the record." },
  { record: "requisition", from: ["approved"], event: "close", to: "closed", actor: "HR Manager or Super Admin", permission: ["requisition", "edit"],
    prerequisites: ["A reason is given"], messages: [], recovery: "Raise a new request if the role is needed again." },

  // ---------- vacancy ----------
  { record: "vacancy", from: ["open"], event: "pause", to: "paused", actor: "HR Manager", permission: ["requisition", "share"], prerequisites: [], messages: [], recovery: "Resume the vacancy; the application link works again." },
  { record: "vacancy", from: ["paused"], event: "resume", to: "open", actor: "HR Manager", permission: ["requisition", "share"], prerequisites: [], messages: [], recovery: "Pause it again." },
  { record: "vacancy", from: ["open", "paused"], event: "close", to: "closed", actor: "HR Manager", permission: ["requisition", "share"], prerequisites: [], messages: [], recovery: "Publish a new vacancy from an approved request." },
  { record: "vacancy", from: ["open", "paused"], event: "fill", to: "filled", actor: "System, when the last opening is filled by a joining", permission: null, prerequisites: ["Employees joined for this vacancy = openings"], messages: [], recovery: "If a joiner does not show, HR reopens by publishing again." },

  // ---------- application ----------
  { record: "application", from: ["received"], event: "start_screening", to: "screening", actor: "HR Staff or HR Manager", permission: ["application", "edit"], prerequisites: [], messages: [], recovery: "No harm: move on or put on hold." },
  { record: "application", from: ["received", "screening"], event: "shortlist", to: "shortlisted", actor: "HR Staff or HR Manager", permission: ["application", "edit"], prerequisites: [], messages: ["application_shortlisted"], recovery: "Put on hold or reject with a reason." },
  { record: "application", from: ["received", "screening", "shortlisted", "interviewing"], event: "hold", to: "on_hold", actor: "HR Staff or HR Manager", permission: ["application", "edit"], prerequisites: ["A reason is given (internal)"], messages: [], recovery: "Resume to continue from screening." },
  { record: "application", from: ["on_hold"], event: "resume", to: "screening", actor: "HR Staff or HR Manager", permission: ["application", "edit"], prerequisites: [], messages: [], recovery: "Put on hold again." },
  { record: "application", from: ["received", "screening", "shortlisted"], event: "request_info", to: "info_requested", actor: "HR Staff or HR Manager", permission: ["application", "send"], prerequisites: ["The question for the candidate is written"], messages: ["info_requested"], recovery: "Mark the information as received when the candidate replies by any channel." },
  { record: "application", from: ["info_requested"], event: "info_received", to: "screening", actor: "HR Staff, HR Manager, or the candidate replying in their portal", permission: ["application", "edit"], prerequisites: [], messages: [], recovery: "Request information again if it is incomplete." },
  { record: "application", from: ["shortlisted", "screening"], event: "interview_scheduled", to: "interviewing", actor: "System, when the first interview is scheduled", permission: null, prerequisites: ["An interview exists for this application"], messages: [], recovery: "Cancel the interview and put the application on hold." },
  { record: "application", from: ["interviewing"], event: "select", to: "selected", actor: "HR Manager (final HR decision)", permission: ["decision", "create"], prerequisites: ["At least one interview is completed", "A final HR decision of \"recommend\" is recorded with a summary"], messages: [], recovery: "Selection only allows an offer to be drafted. Reject with a reason if it was a mistake." },
  { record: "application", from: OPEN_APPLICATION, event: "reject", to: "rejected", actor: "HR Manager or Super Admin (a named person; never automatic)", permission: ["application", "reject"], prerequisites: ["An internal reason is given", "A separate message for the candidate is written or the default is confirmed", "Any open offer is revoked first"], messages: ["application_declined"], recovery: "A rejection is final. The candidate may apply to another vacancy." },
  { record: "application", from: OPEN_APPLICATION, event: "withdraw", to: "withdrawn", actor: "The candidate, from their portal", permission: null, prerequisites: ["The candidate is signed in and owns the application"], messages: [], recovery: "Final. The candidate may apply again to another vacancy." },

  // ---------- interview ----------
  { record: "interview", from: ["scheduled", "rescheduled", "no_show"], event: "reschedule", to: "rescheduled", actor: "HR Staff or HR Manager", permission: ["interview", "edit"], prerequisites: ["New start and end time, end after start", "A reason is given"], messages: ["interview_rescheduled"], recovery: "Reschedule again; reminders follow the new time." },
  { record: "interview", from: ["scheduled", "rescheduled"], event: "complete", to: "completed", actor: "HR Staff, HR Manager or a panel member", permission: ["interview", "edit"], prerequisites: [], messages: [], recovery: "Scorecards stay open for the panel." },
  { record: "interview", from: ["scheduled", "rescheduled"], event: "no_show", to: "no_show", actor: "HR Staff, HR Manager or a panel member", permission: ["interview", "edit"], prerequisites: [], messages: [], recovery: "Reschedule, or reject the application with a reason." },
  { record: "interview", from: ["scheduled", "rescheduled", "no_show"], event: "cancel", to: "cancelled", actor: "HR Staff or HR Manager", permission: ["interview", "edit"], prerequisites: ["A reason is given"], messages: [], recovery: "Schedule a new interview for the same round." },

  // ---------- offer ----------
  { record: "offer", from: ["draft"], event: "submit", to: "pending_approval", actor: "HR Manager", permission: ["offer", "edit"], prerequisites: ["The application is selected", "Pay structure, start date and template are filled", "Perks are only from the approved catalogue", "If pay is outside the salary band, a written reason is given (flagged out of band)"], messages: ["staff_action_needed"], recovery: "Approver can request changes; the offer returns to draft." },
  { record: "offer", from: ["pending_approval"], event: "approve", to: "approved", actor: "Super Admin (founder approval, every offer)", permission: ["offer", "approve"], prerequisites: ["The approver is not the person who drafted the offer", "The second sign-in step was passed in the last 15 minutes", "The offer version is the one that was submitted"], messages: [], recovery: "Approved terms are frozen. Any material edit creates a new version and needs approval again." },
  { record: "offer", from: ["pending_approval"], event: "request_changes", to: "draft", actor: "Super Admin", permission: ["offer", "approve"], prerequisites: ["A reason is given"], messages: ["staff_action_needed"], recovery: "HR edits and submits again." },
  { record: "offer", from: ["approved"], event: "send", to: "sent", actor: "HR Manager", permission: ["offer", "send"], prerequisites: ["The PDF is generated from the approved version (its hash matches)", "A secure link is created for the candidate"], messages: ["offer_sent"], recovery: "Resend creates a fresh link and cancels the old one." },
  { record: "offer", from: ["sent"], event: "accept", to: "accepted", actor: "The candidate, through their secure link", permission: null, prerequisites: ["The link is active and not expired", "The offer has not expired"], messages: [], recovery: "Acceptance starts the signature request. If signing fails, HR resends." },
  { record: "offer", from: ["sent"], event: "decline", to: "declined", actor: "The candidate, through their secure link", permission: null, prerequisites: ["The link is active and not expired"], messages: [], recovery: "HR may draft an amended offer (a new version)." },
  { record: "offer", from: ["sent"], event: "expire", to: "expired", actor: "System, at the expiry time", permission: null, prerequisites: ["Expiry time has passed with no response"], messages: [], recovery: "HR may draft a new version, which needs approval again." },
  { record: "offer", from: ["draft", "pending_approval", "approved", "sent"], event: "revoke", to: "revoked", actor: "HR Manager or Super Admin", permission: ["offer", "revoke"], prerequisites: ["A reason is given"], messages: [], recovery: "All links for the offer stop working at once. Draft a new version if needed." },

  // ---------- signature ----------
  { record: "signature", from: ["requested"], event: "sign", to: "signed", actor: "E-sign provider callback (verified), or the labelled simulation in development", permission: null, prerequisites: ["Callback signature is valid", "The provider event was not processed before", "The signed document hash equals the approved offer version"], messages: ["kyc_requested"], recovery: "A repeated callback is ignored. A forged one is rejected and logged." },
  { record: "signature", from: ["requested"], event: "decline", to: "declined", actor: "E-sign provider callback (verified)", permission: null, prerequisites: ["Callback signature is valid"], messages: [], recovery: "HR contacts the candidate; a new request can be made by resending the offer." },
  { record: "signature", from: ["requested"], event: "expire", to: "expired", actor: "System or provider", permission: null, prerequisites: [], messages: [], recovery: "Resend the offer to create a new request." },

  // ---------- KYC document ----------
  { record: "kyc", from: ["requested", "needs_correction"], event: "submit", to: "submitted", actor: "The candidate, from their portal", permission: null, prerequisites: ["The offer is signed", "The file is a PDF, JPG or PNG up to 5 MB", "When re-uploading, the previous attempt is kept"], messages: ["kyc_submitted"], recovery: "Upload again if the wrong file was chosen, before HR reviews it." },
  { record: "kyc", from: ["submitted"], event: "verify", to: "verified", actor: "HR Manager (a named person)", permission: ["kyc", "approve"], prerequisites: ["The reviewer holds the KYC documents field grant", "The second sign-in step was passed"], messages: [], recovery: "Reopen with a reason if verified by mistake." },
  { record: "kyc", from: ["submitted"], event: "needs_correction", to: "needs_correction", actor: "HR Manager", permission: ["kyc", "reject"], prerequisites: ["A reason the candidate can understand is given"], messages: ["kyc_correction"], recovery: "The candidate uploads again with a note." },
  { record: "kyc", from: ["submitted"], event: "reject", to: "rejected", actor: "HR Manager", permission: ["kyc", "reject"], prerequisites: ["A reason is given"], messages: ["kyc_correction"], recovery: "HR can request the document again, which opens a new attempt." },
  { record: "kyc", from: ["verified", "rejected"], event: "reopen", to: "needs_correction", actor: "HR Manager", permission: ["kyc", "reject"], prerequisites: ["A reason is given (recorded in the audit log)"], messages: ["kyc_correction"], recovery: "The candidate uploads again." },

  // ---------- employment ----------
  { record: "employee", from: ["pending_joining", "deferred"], event: "activate", to: "active", actor: "HR Manager, confirmed by name (joining approval)", permission: ["employee", "create"], prerequisites: ["The offer is signed", "Every required document is verified", "The start date is confirmed", "Required policies are accepted", "The person confirming is authorised and it is not their own record"], messages: ["joining_confirmed"], recovery: "The action is safe to repeat: a second click returns the same employee." },
  { record: "employee", from: ["pending_joining"], event: "defer", to: "deferred", actor: "HR Manager", permission: ["employee", "edit"], prerequisites: ["A new start date and a reason are given"], messages: [], recovery: "Activate on the new date, or mark no-show." },
  { record: "employee", from: ["pending_joining", "deferred"], event: "no_show", to: "no_show", actor: "HR Manager", permission: ["employee", "edit"], prerequisites: ["A reason is given"], messages: [], recovery: "Final for this offer. The vacancy stays open for another candidate." },
];

export class TransitionError extends Error {
  constructor(message: string, public readonly code: "not_allowed" | "stale" | "prerequisite" = "not_allowed") { super(message); this.name = "TransitionError"; }
}

export function findTransition(record: RecordType, event: string, from: string): Transition | null {
  return TRANSITIONS.find((t) => t.record === record && t.event === event && t.from.includes(from)) ?? null;
}

/** Next status for a move, or a clear error. */
export function nextStatus(record: RecordType, event: string, from: string): Transition {
  const t = findTransition(record, event, from);
  if (!t) {
    const known = TRANSITIONS.some((x) => x.record === record && x.event === event);
    throw new TransitionError(known ? `This cannot be done while the ${record} is "${from.replace(/_/g, " ")}".` : `Unknown step "${event}" for ${record}.`);
  }
  return t;
}

/** Events possible from a status (for showing only the buttons that can work). */
export const eventsFrom = (record: RecordType, from: string) => TRANSITIONS.filter((t) => t.record === record && t.from.includes(from));

export const STATUS_LABEL: Record<string, string> = {
  draft: "Draft", submitted: "Waiting for approval", approved: "Approved", changes_requested: "Changes requested", rejected: "Rejected", closed: "Closed",
  open: "Open", paused: "Paused", filled: "Filled",
  received: "New application", screening: "In screening", shortlisted: "Shortlisted", on_hold: "On hold", info_requested: "Information requested", interviewing: "Interviewing",
  selected: "Selected", withdrawn: "Withdrawn",
  scheduled: "Scheduled", rescheduled: "Rescheduled", completed: "Completed", no_show: "No-show", cancelled: "Cancelled",
  pending_approval: "Waiting for founder approval", sent: "Sent to candidate", accepted: "Accepted", declined: "Declined", expired: "Expired", revoked: "Revoked",
  requested: "Requested", signed: "Signed", failed: "Failed",
  needs_correction: "Needs correction", verified: "Verified",
  pending_joining: "Joining pending", active: "Active", deferred: "Joining deferred", on_notice: "On notice", exited: "Exited",
  pending: "Pending",
};

/** "What happens next, and who is responsible" for every application status — shown on every list and detail screen. */
export const APPLICATION_NEXT: Record<string, { next: string; owner: string }> = {
  received: { next: "HR reviews the application", owner: "HR" },
  screening: { next: "HR shortlists, asks for information, or rejects", owner: "HR" },
  shortlisted: { next: "HR schedules the first interview", owner: "HR" },
  on_hold: { next: "HR resumes or rejects", owner: "HR" },
  info_requested: { next: "Candidate replies with the information", owner: "Candidate" },
  interviewing: { next: "Panel fills scorecards, then HR records the final decision", owner: "Panel, then HR Manager" },
  selected: { next: "HR drafts the offer; founder approves; candidate signs; documents; joining", owner: "HR Manager" },
  rejected: { next: "Nothing more. The candidate has been told", owner: "—" },
  withdrawn: { next: "Nothing more. The candidate withdrew", owner: "—" },
};
