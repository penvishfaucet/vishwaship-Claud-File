/**
 * Phase 4 department workspace tables (migration 0087). Re-exported from ./schema. No imports from ./schema (circular).
 * Generated together with the SQL migration from one description; money = bigint paise; pay figures are encrypted (…_enc).
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const ts = (n: string) => timestamp(n, { withTimezone: true });

export const probationReviews = pgTable("probation_reviews", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull(),
  dueDay: text("due_day").notNull(),
  status: text("status").notNull().default("due"),
  reviewerUserId: text("reviewer_user_id"),
  rating: integer("rating"),
  notes: text("notes"),
  extendedTo: text("extended_to"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("probation_reviews_employee_due_unique").on(t.employeeId, t.dueDay)]);

export const employeeExits = pgTable("employee_exits", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull(),
  kind: text("kind").notNull(),
  reason: text("reason").notNull().default(""),
  noticeDay: text("notice_day"),
  lastWorkingDay: text("last_working_day").notNull(),
  status: text("status").notNull().default("requested"),
  handoverToUserId: text("handover_to_user_id"),
  handoverNote: text("handover_note"),
  tasksMoved: integer("tasks_moved").notNull().default(0),
  callsMoved: integer("calls_moved").notNull().default(0),
  approvalsMoved: integer("approvals_moved").notNull().default(0),
  requestedBy: text("requested_by"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  completedBy: text("completed_by"),
  completedAt: ts("completed_at"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("employee_exits_employee_idx").on(t.employeeId, t.status)]);

export const campaigns = pgTable("campaigns", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  channel: text("channel").notNull(),
  objective: text("objective").notNull().default(""),
  startDay: text("start_day").notNull(),
  endDay: text("end_day"),
  status: text("status").notNull().default("planned"),
  ownerUserId: text("owner_user_id"),
  utmSource: text("utm_source").notNull(),
  utmMedium: text("utm_medium").notNull().default(""),
  utmCampaign: text("utm_campaign").notNull(),
  approvedBudgetPaise: bigint("approved_budget_paise", { mode: "number" }).notNull().default(0),
  notes: text("notes"),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("campaigns_utm_unique").on(t.utmCampaign)]);

export const campaignCreatives = pgTable("campaign_creatives", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  title: text("title").notNull(),
  link: text("link"),
  fileId: text("file_id"),
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("pending"),
  submittedBy: text("submitted_by"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("campaign_creatives_campaign_idx").on(t.campaignId)]);

export const campaignBudgetRequests = pgTable("campaign_budget_requests", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
  reason: text("reason").notNull().default(""),
  status: text("status").notNull().default("pending"),
  requestedBy: text("requested_by"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("campaign_budget_requests_campaign_idx").on(t.campaignId)]);

export const campaignSpend = pgTable("campaign_spend", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  day: text("day").notNull(),
  amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
  note: text("note"),
  recordedBy: text("recorded_by"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("campaign_spend_campaign_idx").on(t.campaignId, t.day)]);

export const leadSources = pgTable("lead_sources", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  channel: text("channel").notNull().default("other"),
  active: boolean("active").notNull().default(true),
});

export const payrollRuns = pgTable("payroll_runs", {
  id: text("id").primaryKey(),
  period: text("period").notNull(),
  status: text("status").notNull().default("draft"),
  version: integer("version").notNull().default(1),
  headcount: integer("headcount").notNull().default(0),
  totalsEnc: text("totals_enc"),
  inputsFlowId: text("inputs_flow_id"),
  preparedBy: text("prepared_by"),
  submittedAt: ts("submitted_at"),
  checkedBy: text("checked_by"),
  checkedAt: ts("checked_at"),
  checkNote: text("check_note"),
  releasedBy: text("released_by"),
  releasedAt: ts("released_at"),
  payslipsAt: ts("payslips_at"),
  paidBy: text("paid_by"),
  paidAt: ts("paid_at"),
  paymentRef: text("payment_ref"),
  note: text("note"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("payroll_runs_period_unique").on(t.period)]);

export const payrollLines = pgTable("payroll_lines", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  employeeId: text("employee_id").notNull(),
  userId: text("user_id"),
  workingDays: integer("working_days").notNull().default(0),
  payableHalfDays: integer("payable_half_days").notNull().default(0),
  amountsEnc: text("amounts_enc").notNull(),
  payslipFileId: text("payslip_file_id"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("payroll_lines_run_employee_unique").on(t.runId, t.employeeId)]);

export const expenseClaims = pgTable("expense_claims", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  employeeId: text("employee_id"),
  departmentId: text("department_id"),
  day: text("day").notNull(),
  category: text("category").notNull(),
  amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
  note: text("note").notNull().default(""),
  fileId: text("file_id"),
  status: text("status").notNull().default("pending"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  paidBy: text("paid_by"),
  paidAt: ts("paid_at"),
  paymentRef: text("payment_ref"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("expense_claims_user_idx").on(t.userId, t.status)]);

export const payables = pgTable("payables", {
  id: text("id").primaryKey(),
  vendor: text("vendor").notNull(),
  reference: text("reference").notNull().default(""),
  category: text("category").notNull().default("other"),
  amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
  dueDay: text("due_day"),
  status: text("status").notNull().default("pending"),
  note: text("note"),
  createdBy: text("created_by"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  paidBy: text("paid_by"),
  paidAt: ts("paid_at"),
  paymentRef: text("payment_ref"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("payables_status_idx").on(t.status, t.dueDay)]);

export const salesQuotes = pgTable("sales_quotes", {
  id: text("id").primaryKey(),
  number: text("number").notNull(),
  leadId: text("lead_id").notNull(),
  title: text("title").notNull(),
  offerText: text("offer_text").notNull().default(""),
  markupBps: integer("markup_bps"),
  validUntil: text("valid_until"),
  status: text("status").notNull().default("draft"),
  rateExceptionId: text("rate_exception_id"),
  lostReason: text("lost_reason"),
  createdBy: text("created_by"),
  sentAt: ts("sent_at"),
  closedAt: ts("closed_at"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
  // ---- Sales360 quotation = customised rate link (migration 0094); null on the team portal's text quotes ----
  linkId: text("link_id"),
  plan: text("plan"),
  origin: text("origin"),
  adjBps: integer("adj_bps"),
  coverBps: integer("cover_bps"),
  approvedBy: text("approved_by"),
  approvedAt: ts("approved_at"),
  decisionNote: text("decision_note"),
}, (t) => [index("sales_quotes_status_idx").on(t.status, t.validUntil), uniqueIndex("sales_quotes_number_unique").on(t.number), index("sales_quotes_lead_idx").on(t.leadId)]);

export const rateExceptions = pgTable("rate_exceptions", {
  id: text("id").primaryKey(),
  leadId: text("lead_id"),
  orgId: text("org_id"),
  quoteId: text("quote_id"),
  standardMarkupBps: integer("standard_markup_bps").notNull(),
  requestedMarkupBps: integer("requested_markup_bps").notNull(),
  expectedMonthlyShipments: integer("expected_monthly_shipments").notNull().default(0),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  version: integer("version").notNull().default(1),
  requestedBy: text("requested_by"),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("rate_exceptions_lead_idx").on(t.leadId)]);

export const accountHandoffs = pgTable("account_handoffs", {
  id: text("id").primaryKey(),
  leadId: text("lead_id").notNull(),
  orgId: text("org_id"),
  salesUserId: text("sales_user_id"),
  status: text("status").notNull().default("open"),
  summary: text("summary").notNull().default(""),
  discovery: jsonb("discovery").notNull().default({}),
  createdBy: text("created_by"),
  linkedAt: ts("linked_at"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("account_handoffs_lead_unique").on(t.leadId)]);

export const deptFlows = pgTable("dept_flows", {
  id: text("id").primaryKey(),
  flow: text("flow").notNull(),
  recordType: text("record_type").notNull(),
  recordId: text("record_id").notNull(),
  title: text("title").notNull().default(""),
  fromDepartment: text("from_department"),
  toDepartment: text("to_department"),
  ownerUserId: text("owner_user_id"),
  ownerRole: text("owner_role"),
  status: text("status").notNull().default("open"),
  slaDueAt: ts("sla_due_at"),
  acceptedAt: ts("accepted_at"),
  doneAt: ts("done_at"),
  payload: jsonb("payload").notNull().default({}),
  attempts: integer("attempts").notNull().default(1),
  lastError: text("last_error"),
  escalatedAt: ts("escalated_at"),
  startedBy: text("started_by"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
  updatedAt: ts("updated_at").notNull().default(sql`now()`),
}, (t) => [uniqueIndex("dept_flows_record_unique").on(t.flow, t.recordType, t.recordId), index("dept_flows_status_idx").on(t.status, t.slaDueAt)]);

/** A salary proposed by HR for a person (first salary on record for existing staff, or a change). The owner approves. */
export const salaryChanges = pgTable("salary_changes", {
  id: text("id").primaryKey(),
  employeeId: text("employee_id").notNull(),
  effectiveDay: text("effective_day").notNull(),
  annualCtcPaiseEnc: text("annual_ctc_paise_enc").notNull(),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("pending"),
  requestedBy: text("requested_by").notNull(),
  decidedBy: text("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
  createdAt: ts("created_at").notNull().default(sql`now()`),
}, (t) => [index("salary_changes_employee_idx").on(t.employeeId, t.status)]);
