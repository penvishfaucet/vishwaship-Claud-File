/**
 * Internal Management Portal tables (migrations 0082 foundation, 0083 hiring). Re-exported from ./schema.
 * Foreign keys live in the SQL migrations; they are not repeated here so this file never imports ./schema
 * (which would be a circular import). Money = bigint paise. Salary figures are stored encrypted (…_enc).
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const id = () => text("id").primaryKey();
const ts = (n: string) => timestamp(n, { withTimezone: true });
const created = () => ts("created_at").notNull().default(sql`now()`);
const paise = (n: string) => bigint(n, { mode: "number" });

// ---------- organisation and permissions ----------
export const departments = pgTable("departments", {
  id: id(),
  key: text("key").notNull().unique(), // hr | marketing | finance | sales
  name: text("name").notNull(),
  managerUserId: text("manager_user_id"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});

export const teamRoles = pgTable("team_roles", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  system: boolean("system").notNull().default(false),
  createdAt: created(),
});

export const teamRolePermissions = pgTable("team_role_permissions", {
  id: id(),
  roleId: text("role_id").notNull(),
  resource: text("resource").notNull(),
  action: text("action").notNull(), // view | create | edit | approve | reject | assign | export | share | send | revoke
  scope: text("scope").notNull(), // self | assigned | team | department | company
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("team_role_permissions_uq").on(t.roleId, t.resource, t.action)]);

export const teamUserRoles = pgTable("team_user_roles", {
  id: id(),
  userId: text("user_id").notNull(),
  roleId: text("role_id").notNull(),
  departmentId: text("department_id"),
  grantedBy: text("granted_by"),
  grantedAt: ts("granted_at").notNull().default(sql`now()`),
  revokedAt: ts("revoked_at"),
  revokedBy: text("revoked_by"),
  reason: text("reason"),
}, (t) => [index("team_user_roles_user").on(t.userId)]);

/** Explicit grant to see a protected field: salary | kyc_documents | bank_details. */
export const teamFieldGrants = pgTable("team_field_grants", {
  id: id(),
  userId: text("user_id").notNull(),
  field: text("field").notNull(),
  grantedBy: text("granted_by").notNull(),
  reason: text("reason").notNull(),
  expiresAt: ts("expires_at"),
  revokedAt: ts("revoked_at"),
  createdAt: created(),
});

/** One row every time a protected field is shown to someone. Append-only (database trigger). */
export const teamSensitiveViews = pgTable("team_sensitive_views", {
  id: id(),
  userId: text("user_id").notNull(),
  field: text("field").notNull(),
  recordType: text("record_type").notNull(),
  recordId: text("record_id").notNull(),
  createdAt: created(),
});

/** Second sign-in step passed in this session, valid for a short time, required before sensitive actions. */
export const teamStepUps = pgTable("team_step_ups", {
  sessionId: text("session_id").primaryKey(),
  userId: text("user_id").notNull(),
  method: text("method").notNull(), // totp | otp
  verifiedAt: ts("verified_at").notNull().default(sql`now()`),
  expiresAt: ts("expires_at").notNull(),
});

export const approvalThresholds = pgTable("approval_thresholds", {
  id: id(),
  kind: text("kind").notNull(),
  departmentId: text("department_id"),
  maxPaise: paise("max_paise").notNull(),
  approverRole: text("approver_role").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const delegations = pgTable("delegations", {
  id: id(),
  fromUserId: text("from_user_id").notNull(),
  toUserId: text("to_user_id").notNull(),
  scope: text("scope").notNull(), // approvals | all
  startsAt: ts("starts_at").notNull().default(sql`now()`),
  endsAt: ts("ends_at"),
  reason: text("reason").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
});

export const managerAppointments = pgTable("manager_appointments", {
  id: id(),
  departmentId: text("department_id").notNull(),
  userId: text("user_id").notNull(),
  appointedBy: text("appointed_by").notNull(),
  fromAt: ts("from_at").notNull().default(sql`now()`),
  toAt: ts("to_at"),
  reason: text("reason"),
});

// ---------- shared engines ----------
/** Outbox: written in the same transaction as the change, dispatched to automation rules after commit. */
export const domainEvents = pgTable("domain_events", {
  id: id(),
  type: text("type").notNull(),
  recordType: text("record_type").notNull(),
  recordId: text("record_id").notNull(),
  payload: jsonb("payload").notNull().default({}),
  actorUserId: text("actor_user_id"),
  dispatchedAt: ts("dispatched_at"),
  createdAt: created(),
});

export const automationRules = pgTable("automation_rules", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  triggerType: text("trigger_type").notNull(), // event | schedule | deadline
  triggerConfig: jsonb("trigger_config").notNull().default({}),
  actionType: text("action_type").notNull(),
  actionConfig: jsonb("action_config").notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const automationRuns = pgTable("automation_runs", {
  id: id(),
  ruleId: text("rule_id").notNull(),
  eventId: text("event_id"),
  recordType: text("record_type"),
  recordId: text("record_id"),
  dedupeKey: text("dedupe_key").notNull().unique(),
  status: text("status").notNull(), // running | ok | failed | skipped
  result: jsonb("result"),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  startedAt: ts("started_at").notNull().default(sql`now()`),
  finishedAt: ts("finished_at"),
});

export const teamNotifications = pgTable("team_notifications", {
  id: id(),
  eventKey: text("event_key").notNull(),
  templateKey: text("template_key").notNull(),
  channel: text("channel").notNull(), // email | whatsapp | in_app
  recipientUserId: text("recipient_user_id"),
  recipientAddress: text("recipient_address"),
  recipientMasked: text("recipient_masked").notNull(),
  dedupeKey: text("dedupe_key").notNull().unique(), // event + template + recipient + channel
  status: text("status").notNull().default("queued"), // queued | sent | delivered | simulated | failed
  mode: text("mode").notNull().default("mock"), // mock | live
  subject: text("subject"),
  body: text("body").notNull(),
  providerMessageId: text("provider_message_id"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  recordType: text("record_type"),
  recordId: text("record_id"),
  readAt: ts("read_at"),
  sentAt: ts("sent_at"),
  createdAt: created(),
});

/** Messages, appointment letters and policies. status: draft | pending_legal_review | approved | retired. */
export const teamTemplates = pgTable("team_templates", {
  id: id(),
  key: text("key").notNull(),
  channel: text("channel").notNull(), // email | whatsapp | document
  kind: text("kind").notNull().default("message"), // message | letter | policy
  version: integer("version").notNull().default(1),
  name: text("name").notNull(),
  subject: text("subject"),
  body: text("body").notNull(),
  variables: jsonb("variables").notNull().default([]),
  status: text("status").notNull().default("draft"),
  createdBy: text("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("team_templates_uq").on(t.key, t.channel, t.version)]);

export const teamFiles = pgTable("team_files", {
  id: id(),
  storageKey: text("storage_key").notNull(),
  ownerType: text("owner_type").notNull(),
  ownerId: text("owner_id").notNull(),
  kind: text("kind").notNull(), // cv | kyc | offer_pdf | signed_offer
  sensitivity: text("sensitivity").notNull().default("private"), // private | kyc
  fileName: text("file_name").notNull(),
  mime: text("mime").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  sha256: text("sha256").notNull(),
  uploadedBy: text("uploaded_by"),
  deletedAt: ts("deleted_at"),
  createdAt: created(),
});

/** One row per expiring link issued. Append-only (database trigger). */
export const teamFileAccess = pgTable("team_file_access", {
  id: id(),
  fileId: text("file_id").notNull(),
  userId: text("user_id").notNull(),
  userKind: text("user_kind").notNull(),
  purpose: text("purpose").notNull(),
  createdAt: created(),
});

export const approvals = pgTable("approvals", {
  id: id(),
  kind: text("kind").notNull(), // headcount | compensation | exception | joining | …
  recordType: text("record_type").notNull(),
  recordId: text("record_id").notNull(),
  recordVersion: integer("record_version").notNull().default(1),
  departmentId: text("department_id"),
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  amountPaise: paise("amount_paise"),
  requestedBy: text("requested_by").notNull(),
  ownerUserId: text("owner_user_id"),
  ownerRole: text("owner_role").notNull(),
  dueAt: ts("due_at"),
  status: text("status").notNull().default("pending"), // pending | approved | changes_requested | rejected | cancelled
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  reason: text("reason"),
  createdAt: created(),
});

export const approvalEvents = pgTable("approval_events", {
  id: id(),
  approvalId: text("approval_id").notNull(),
  actorUserId: text("actor_user_id"),
  action: text("action").notNull(),
  note: text("note"),
  createdAt: created(),
});

// ---------- hiring ----------
export const requisitions = pgTable("requisitions", {
  id: id(),
  number: text("number").notNull().unique(),
  departmentId: text("department_id").notNull(),
  title: text("title").notNull(),
  headcount: integer("headcount").notNull().default(1),
  jobDescription: text("job_description").notNull().default(""),
  employmentType: text("employment_type").notNull(), // permanent | fixed_term | internship
  location: text("location").notNull().default(""),
  reportingManagerId: text("reporting_manager_id"),
  bandMinPaise: paise("band_min_paise"),
  bandMaxPaise: paise("band_max_paise"),
  urgency: text("urgency").notNull().default("normal"), // low | normal | high
  targetDate: ts("target_date"),
  status: text("status").notNull().default("draft"),
  version: integer("version").notNull().default(1),
  requestedBy: text("requested_by").notNull(),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const vacancies = pgTable("vacancies", {
  id: id(),
  requisitionId: text("requisition_id").notNull().unique(),
  departmentId: text("department_id").notNull(),
  title: text("title").notNull(),
  publicToken: text("public_token").notNull().unique(),
  status: text("status").notNull().default("open"), // open | paused | filled | closed
  openings: integer("openings").notNull().default(1),
  filled: integer("filled").notNull().default(0),
  publishedBy: text("published_by"),
  publishedAt: ts("published_at").notNull().default(sql`now()`),
  closedAt: ts("closed_at"),
});

export const candidates = pgTable("candidates", {
  id: id(),
  userId: text("user_id").unique(),
  name: text("name").notNull(),
  email: text("email"),
  mobile: text("mobile"),
  emailVerifiedAt: ts("email_verified_at"),
  mobileVerifiedAt: ts("mobile_verified_at"),
  city: text("city"),
  createdAt: created(),
});

export const applications = pgTable("applications", {
  id: id(),
  referenceId: text("reference_id").notNull().unique(),
  vacancyId: text("vacancy_id").notNull(),
  departmentId: text("department_id").notNull(),
  candidateId: text("candidate_id").notNull(),
  status: text("status").notNull().default("received"),
  source: text("source").notNull().default("link"), // link | added_by_hr
  cvFileId: text("cv_file_id"),
  noticePeriodDays: integer("notice_period_days"),
  expectedPayPaise: paise("expected_pay_paise"),
  currentJob: text("current_job"),
  coverNote: text("cover_note"),
  privacyAckAt: ts("privacy_ack_at"),
  duplicateOf: text("duplicate_of"),
  assignedTo: text("assigned_to"),
  rejectReasonInternal: text("reject_reason_internal"),
  rejectMessageCandidate: text("reject_message_candidate"),
  withdrawnAt: ts("withdrawn_at"),
  version: integer("version").notNull().default(1),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("applications_vacancy_candidate_unique").on(t.vacancyId, t.candidateId)]);

/** Internal notes. Never returned by any candidate route. */
export const applicationNotes = pgTable("application_notes", {
  id: id(),
  applicationId: text("application_id").notNull(),
  authorUserId: text("author_user_id").notNull(),
  body: text("body").notNull(),
  createdAt: created(),
});

/** Timeline of every stage change across application, interview, offer, signature, KYC and employment. */
export const applicationEvents = pgTable("application_events", {
  id: id(),
  applicationId: text("application_id").notNull(),
  recordType: text("record_type").notNull(),
  recordId: text("record_id").notNull(),
  event: text("event").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  actorUserId: text("actor_user_id"),
  actorKind: text("actor_kind").notNull(), // staff | candidate | system | provider
  note: text("note"),
  candidateVisible: boolean("candidate_visible").notNull().default(false),
  simulated: boolean("simulated").notNull().default(false),
  createdAt: created(),
});

export const interviews = pgTable("interviews", {
  id: id(),
  applicationId: text("application_id").notNull(),
  departmentId: text("department_id").notNull(),
  round: integer("round").notNull().default(1),
  title: text("title").notNull().default("Interview"),
  mode: text("mode").notNull().default("video"), // video | phone | in_person
  startsAt: ts("starts_at").notNull(),
  endsAt: ts("ends_at").notNull(),
  meetingLink: text("meeting_link"),
  location: text("location"),
  status: text("status").notNull().default("scheduled"), // scheduled | rescheduled | completed | no_show | cancelled
  rescheduleCount: integer("reschedule_count").notNull().default(0),
  rescheduleReason: text("reschedule_reason"),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const interviewPanel = pgTable("interview_panel", {
  interviewId: text("interview_id").notNull(),
  userId: text("user_id").notNull(),
}, (t) => [primaryKey({ name: "interview_panel_pk", columns: [t.interviewId, t.userId] })]);

export const scorecardTemplates = pgTable("scorecard_templates", {
  id: id(),
  departmentId: text("department_id").notNull(),
  name: text("name").notNull(),
  criteria: jsonb("criteria").notNull().default([]), // [{ key, label, help }]
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});

export const scorecards = pgTable("scorecards", {
  id: id(),
  interviewId: text("interview_id").notNull(),
  applicationId: text("application_id").notNull(),
  interviewerUserId: text("interviewer_user_id").notNull(),
  templateId: text("template_id"),
  status: text("status").notNull().default("pending"), // pending | submitted
  ratings: jsonb("ratings").notNull().default([]), // [{ key, score 1-5, note }]
  recommendation: text("recommendation"), // strong_yes | yes | no | strong_no
  comments: text("comments"),
  submittedAt: ts("submitted_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("scorecards_interview_user_unique").on(t.interviewId, t.interviewerUserId)]);

export const hiringDecisions = pgTable("hiring_decisions", {
  id: id(),
  applicationId: text("application_id").notNull().unique(),
  decision: text("decision").notNull(), // recommend | hold | reject
  summary: text("summary").notNull(),
  decidedBy: text("decided_by").notNull(),
  decidedAt: ts("decided_at").notNull().default(sql`now()`),
});

export const perkCatalogue = pgTable("perk_catalogue", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  active: boolean("active").notNull().default(true),
});

export const offers = pgTable("offers", {
  id: id(),
  applicationId: text("application_id").notNull(),
  departmentId: text("department_id").notNull(),
  version: integer("version").notNull().default(1),
  templateType: text("template_type").notNull(), // permanent | fixed_term | internship
  templateVersion: integer("template_version"),
  jobTitle: text("job_title").notNull(),
  /** Encrypted JSON: [{ label, monthlyPaise }]. Protected field "salary". */
  payEnc: text("pay_enc").notNull(),
  /** Encrypted integer (paise). Protected field "salary". */
  annualCtcPaiseEnc: text("annual_ctc_paise_enc").notNull(),
  startDate: ts("start_date"),
  probationMonths: integer("probation_months"),
  noticePeriodDays: integer("notice_period_days"),
  perks: jsonb("perks").notNull().default([]),
  outOfBand: boolean("out_of_band").notNull().default(false),
  outOfBandReason: text("out_of_band_reason"),
  status: text("status").notNull().default("draft"),
  termsHash: text("terms_hash"),
  pdfFileId: text("pdf_file_id"),
  expiresAt: ts("expires_at"),
  approvedBy: text("approved_by"),
  approvedAt: ts("approved_at"),
  sentAt: ts("sent_at"),
  respondedAt: ts("responded_at"),
  declineReason: text("decline_reason"),
  createdBy: text("created_by").notNull(),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("offers_application_version_unique").on(t.applicationId, t.version)]);

export const offerLinks = pgTable("offer_links", {
  id: id(),
  offerId: text("offer_id").notNull(),
  offerVersion: integer("offer_version").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  status: text("status").notNull().default("active"), // active | used | revoked | expired
  expiresAt: ts("expires_at").notNull(),
  createdAt: created(),
});

export const signatures = pgTable("signatures", {
  id: id(),
  offerId: text("offer_id").notNull(),
  offerVersion: integer("offer_version").notNull(),
  applicationId: text("application_id").notNull(),
  provider: text("provider").notNull(),
  providerRef: text("provider_ref"),
  documentSha256: text("document_sha256").notNull(),
  status: text("status").notNull().default("requested"), // requested | signed | declined | expired | failed
  simulated: boolean("simulated").notNull().default(false),
  signedAt: ts("signed_at"),
  signedFileId: text("signed_file_id"),
  createdAt: created(),
}, (t) => [uniqueIndex("signatures_offer_version_unique").on(t.offerId, t.offerVersion)]);

export const signatureEvents = pgTable("signature_events", {
  id: id(),
  signatureId: text("signature_id").notNull(),
  providerEventId: text("provider_event_id").notNull().unique(),
  event: text("event").notNull(),
  payloadRedacted: jsonb("payload_redacted").notNull().default({}),
  createdAt: created(),
});

export const kycRequirements = pgTable("kyc_requirements", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  help: text("help").notNull().default(""),
  required: boolean("required").notNull().default(true),
  employmentTypes: jsonb("employment_types").notNull().default([]), // empty = all
  maskNumber: boolean("mask_number").notNull().default(false),
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
});

export const kycSubmissions = pgTable("kyc_submissions", {
  id: id(),
  applicationId: text("application_id").notNull(),
  requirementId: text("requirement_id").notNull(),
  attempt: integer("attempt").notNull().default(1),
  status: text("status").notNull().default("requested"), // requested | submitted | needs_correction | verified | rejected
  fileId: text("file_id"),
  maskedNumber: text("masked_number"),
  reviewerUserId: text("reviewer_user_id"),
  reviewReason: text("review_reason"),
  reuploadReason: text("reupload_reason"),
  submittedAt: ts("submitted_at"),
  reviewedAt: ts("reviewed_at"),
  createdAt: created(),
}, (t) => [uniqueIndex("kyc_submissions_attempt_unique").on(t.applicationId, t.requirementId, t.attempt)]);

export const policyAcceptances = pgTable("policy_acceptances", {
  id: id(),
  applicationId: text("application_id").notNull(),
  templateKey: text("template_key").notNull(),
  templateVersion: integer("template_version").notNull(),
  acceptedAt: ts("accepted_at").notNull().default(sql`now()`),
  ip: text("ip"),
}, (t) => [uniqueIndex("policy_acceptances_unique").on(t.applicationId, t.templateKey, t.templateVersion)]);

export const employees = pgTable("employees", {
  id: id(),
  employeeCode: text("employee_code").notNull().unique(),
  userId: text("user_id").unique(),
  applicationId: text("application_id").unique(),
  candidateId: text("candidate_id"),
  departmentId: text("department_id"),
  managerUserId: text("manager_user_id"),
  jobTitle: text("job_title").notNull().default(""),
  employmentType: text("employment_type").notNull().default("permanent"),
  location: text("location"),
  status: text("status").notNull().default("pending_joining"), // pending_joining | active | deferred | no_show | on_notice | exited
  startDate: ts("start_date"),
  joinedAt: ts("joined_at"),
  deferredTo: ts("deferred_to"),
  statusReason: text("status_reason"),
  source: text("source").notNull().default("hiring"), // hiring | existing_staff
  activatedBy: text("activated_by"),
  createdAt: created(),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const employeeCompensation = pgTable("employee_compensation", {
  id: id(),
  employeeId: text("employee_id").notNull(),
  effectiveFrom: ts("effective_from").notNull(),
  payEnc: text("pay_enc").notNull(),
  annualCtcPaiseEnc: text("annual_ctc_paise_enc").notNull(),
  offerId: text("offer_id"),
  createdBy: text("created_by"),
  createdAt: created(),
});

export const employeeBankDetails = pgTable("employee_bank_details", {
  employeeId: text("employee_id").primaryKey(),
  detailsEnc: text("details_enc").notNull(),
  accountMasked: text("account_masked").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
});

export const onboardingChecklists = pgTable("onboarding_checklists", {
  id: id(),
  employeeId: text("employee_id").notNull().unique(),
  items: jsonb("items").notNull().default([]), // [{ key, label, done, doneAt }]
  status: text("status").notNull().default("open"),
  createdAt: created(),
});

export const teamCounters = pgTable("team_counters", {
  key: text("key").primaryKey(),
  value: integer("value").notNull().default(0),
});
