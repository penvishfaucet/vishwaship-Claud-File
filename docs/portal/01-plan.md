# Phase 0 — Plan

Read `00-discovery.md` first. This plan follows the conventions found there: Next.js App Router, Drizzle with hand-written idempotent SQL migrations, zod, server actions and route handlers, the existing job queue, storage, email and WhatsApp services, hand-written CSS with the brand tokens, Vitest with PGlite.

Nothing here adds a framework, an ORM, a UI library or a second auth system.

## 1. Architecture decisions

| Topic | Decision |
| --- | --- |
| Where the internal portal lives | A new area `/team/**` with its own shell (`TeamShell`), navigation and dashboard. `/admin` stays the operations console, unchanged. Staff who hold both see a link between them |
| Who can sign in | The existing staff session (`users.kind = 'staff'`, cookie `vs_ss`). A new guard `requireTeam(action, resource)` is added next to `requireStaff`. New employees are created with `staff_role = NULL`, so the existing `requireStaff` keeps them out of `/admin` without any change to the enum |
| Candidates | A new `users.kind = 'candidate'` with its own cookie (`vs_cd`) and area `/candidate/**`. `kind` is free text, so no schema change is needed for it. Sign-in by emailed or WhatsApp one-time code using the existing `otp_challenges` |
| Permissions | Stored in data (new tables), checked by one function `authorize()`. The old hard-coded matrix in `rbac.ts` keeps working for `/admin`; the owner role maps to Super Admin |
| Code layout | `src/server/team/**` (services), `src/app/team/**`, `src/app/candidate/**`, `src/app/api/team/**`, `src/components/team/**`, `src/lib/team/**` (shared constants and all UI strings in `strings.ts`), `src/styles/team.css` |
| Schema | New tables in `src/server/db/schema-team.ts`, re-exported from `schema.ts`. Migrations continue the numbering from `0082_` |
| Switch | A setting `internal_portal` (off by default). While off, `/team` and `/candidate` return "not found". Local development and tests turn it on |
| Delivery mode | A setting `team_delivery_mode` = `mock` or `live`, default `mock`. In mock mode, portal emails and WhatsApp messages are stored and shown on screen with a "Simulated" label and never reach a provider, even if provider keys exist |

## 2. Data model

Conventions: `id` text primary key, `created_at`, money in paise, timestamps with time zone, soft deactivation instead of delete. "U:" marks unique constraints.

### 2.1 Permissions and organisation (Phase 1)

| Table | Key columns | Notes |
| --- | --- | --- |
| `departments` | key (hr, marketing, finance, sales, plus admin), name, manager_user_id, active | U: key. One accountable manager each |
| `team_roles` | key, name, system (bool) | U: key. Seeded: super_admin, hr_manager, department_manager, hr_staff, interviewer, finance_manager, finance_staff, department_staff |
| `team_role_permissions` | role_id, resource, action, scope | U: (role_id, resource, action). action: view, create, edit, approve, reject, assign, export, share, send, revoke. scope: self, assigned, team, department, company |
| `team_user_roles` | user_id, role_id, department_id, granted_by, granted_at, revoked_at, revoked_by | U: (user_id, role_id, department_id) where revoked_at is null |
| `team_field_grants` | user_id, field (salary, kyc_documents, bank_details), granted_by, reason, expires_at, revoked_at | Explicit grants for sensitive fields |
| `team_sensitive_views` | user_id, field, record_type, record_id, at | Every view of a protected field. Insert only |
| `approval_thresholds` | kind, department_id, max_paise, approver_role | For offers, expenses, payroll, rate exceptions |
| `delegations` | from_user_id, to_user_id, scope, starts_at, ends_at, reason, created_by | Temporary and emergency reassignment |
| `manager_appointments` | department_id, user_id, appointed_by, from_at, to_at, reason | History of manager changes |

`audit_log` gets three additive, nullable columns: `before` (jsonb), `after` (jsonb), `reason` (text). A database trigger rejects UPDATE and DELETE on `audit_log` and on `team_sensitive_views`.

Rules enforced in `authorize()` and in tests: nobody grants a permission they do not hold; nobody approves their own request; a suspended or deactivated user has no rights; replacing a manager reassigns their open queue items and revokes their manager role in one transaction.

### 2.2 Shared engines (Phase 1)

| Table | Key columns | Notes |
| --- | --- | --- |
| `domain_events` | type, record_type, record_id, payload, actor_user_id, dispatched_at | Outbox. Written inside the same transaction as the change |
| `automation_rules` | key, name, trigger_type (event, schedule, deadline), trigger_config, action_type, action_config, enabled, updated_by | U: key. Timings editable without code |
| `automation_runs` | rule_id, event_id, dedupe_key, status (ok, failed, skipped), result, error, attempts, started_at, finished_at | U: dedupe_key. Shown on the Automation health screen |
| `team_notifications` | event_key, template_key, recipient_user_id or recipient_address, channel (email, whatsapp, in_app), dedupe_key, status (queued, sent, delivered, failed, simulated), provider_message_id, attempts, last_error, payload | U: dedupe_key = event + template + recipient + channel |
| `team_templates` | key, channel, version, subject, body, variables, status (draft, pending_legal_review, approved, retired), created_by | U: (key, channel, version). Covers messages, appointment letters and policies |
| `team_files` | storage_key, owner_type, owner_id, kind, mime, size_bytes, sha256, uploaded_by | Uses the existing encrypted private storage |
| `team_file_access` | file_id, user_id, purpose, at | One row per link issued. Insert only |
| `approvals` | kind (headcount, compensation, exception, joining, leave, expense, payroll, rate_exception, budget, permission), record_type, record_id, record_version, requested_by, owner_user_id, due_at, status (pending, approved, changes_requested, rejected, cancelled), decided_by, decided_at, reason | U: (record_type, record_id, record_version, kind) where status is pending. The version column gives protection against two people deciding at once and makes approvals reset after a material edit |
| `approval_events` | approval_id, actor_user_id, action, note, at | History |

### 2.3 Hiring (Phase 1)

Separate records and separate statuses for each stage, as the prompt requires.

| Table | Status values | Unique constraints and notes |
| --- | --- | --- |
| `requisitions` | draft, submitted, approved, changes_requested, rejected, closed | department, role title, headcount, JD, type, location, reporting manager, salary band (min, max paise), urgency, target date |
| `vacancies` | open, paused, filled, closed | U: public_token. One vacancy per approved requisition. The token is the application link |
| `candidates` | (a person, no status) | U: user_id. Name, verified email and/or mobile |
| `applications` | received, screening, shortlisted, on_hold, info_requested, interviewing, selected, rejected, withdrawn | U: reference_id. U: (vacancy_id, candidate_id). Fields: CV file, notice period, expected pay, privacy acknowledgement time, duplicate_of (flag when the same email or mobile applied elsewhere), internal reject reason, separate candidate message |
| `application_notes` | | Internal only. Never returned by any candidate route |
| `interviews` | scheduled, rescheduled, completed, no_show, cancelled | round number, start and end time, meeting link, mode. U: (application_id, round) where status is not cancelled |
| `interview_panel` | | U: (interview_id, user_id) |
| `scorecard_templates` | | Per department. Criteria as jsonb |
| `scorecards` | pending, submitted | U: (interview_id, interviewer_user_id) |
| `hiring_decisions` | recommend, hold, reject | One final HR decision per application. U: application_id |
| `perk_catalogue` | active, retired | Approved perks only |
| `offers` | draft, pending_approval, approved, sent, accepted, declined, expired, revoked | U: (application_id, version). Template type (permanent, fixed_term, internship), pay structure (jsonb, paise), start date, probation, perks, out_of_band flag, terms_hash. Approved terms are frozen; any material edit creates a new version and resets approval |
| `offer_links` | active, used, revoked, expired | U: token_hash. Amended offers revoke old links |
| `signatures` | requested, signed, declined, expired, failed | U: (offer_id, offer_version). provider, provider_ref, document sha256 |
| `signature_events` | | U: provider_event_id. Makes repeated provider callbacks harmless |
| `kyc_requirements` | | Configurable document list per employment type |
| `kyc_submissions` | requested, submitted, needs_correction, verified, rejected | U: (application_id, requirement_id, attempt). File reference, reviewer, reason. Re-upload creates the next attempt |
| `policy_acceptances` | | U: (candidate_id or employee_id, template_key, version) |
| `employees` | pending_joining, active, deferred, no_show, on_notice, exited | U: employee_code. U: user_id. U: application_id. These three constraints are what make the joining action safe to repeat |
| `employee_compensation` | | Effective-dated salary. Protected field |
| `employee_bank_details` | | Encrypted with the existing crypto helper, masked on read. Protected field |
| `employee_code_seq` | | Single-row counter updated in the activation transaction |

All stage changes go through one function, `transition(recordType, id, event, actor, input)`, driven by a transition table in code (`src/lib/team/transitions.ts`) that is also rendered into the Phase 1 documentation, so the document and the code cannot drift apart.

### 2.4 Daily work (Phase 2)

`tasks` (owner, priority, due, SLA, status, source rule, handover), `task_checklist_items`, `task_comments`, `task_attachments`, `task_templates` (role, recurrence; U: (template_id, owner, period) on generated tasks so a schedule that runs twice creates one task), `calls` (generic follow-up calls; for Sales it references `crm_leads` and writes to the existing `crm_activities`), `attendance_days` (U: (employee_id, day); seeded from check-in/out, with `staff_presence` as supporting evidence), `leave_types`, `leave_balances`, `leave_requests`, `announcements`, `employee_requests`, `onboarding_checklists`, `payslips` (file references), `staffing_requests` (the Add Staff workflow).

### 2.5 Clients (Phase 3)

Mostly changes to existing tables, all additive and nullable: `tickets` gains team, priority, sla_due_at, first_response_at, assigned_to; `org_settings` gains keys for the low-wallet threshold and courier recommendation rule; a new `client_checklists` table for the first-run checklist linked to a Sales handoff; `ndr_cases` gains action_due_at. No existing column changes type or meaning.

### 2.6 Departments (Phase 4)

HR: `probation_reviews`, `training_tasks` (uses tasks), `exits`. Marketing: `campaigns`, `creative_approvals` (uses approvals), `budget_requests`, `lead_sources` with an explicit "unknown" source; leads stay in `crm_leads` with added nullable columns (campaign_id, utm fields, lost_reason, B2B/B2C, lanes, weights, COD need). Finance: `payroll_runs`, `payroll_lines`, `expense_claims`, `payables`, `receivables` (views over existing billing where possible). Sales: `sales_quotes`, `rate_exceptions` (uses approvals), `account_handoffs`.

### 2.7 Owner (Phase 5)

No new core tables. `export_log` and `retention_settings` only.

## 3. Routes and permissions

Every page uses `requireTeam(action, resource)`, and every record read passes through a scope filter built by `scopeWhere(session, resource)`. The same service functions back the pages, the APIs and the exports, so an export cannot return more than the screen.

### Phase 1

| Route | Purpose | Permission (resource : action, minimum scope) |
| --- | --- | --- |
| `/team/` | Hiring Overview dashboard | hiring : view, department |
| `/team/openings/`, `/team/openings/new/`, `/team/openings/[id]/` | Requisitions and vacancies | requisition : view / create / approve |
| `/team/candidates/`, `/team/candidates/[id]/` | Pipeline (Kanban and table), candidate detail with tabs | application : view, assigned or department. Tabs: offer : view, kyc : view, notes : view |
| `/team/interviews/` | Schedule, reschedule, scorecards | interview : view / create / edit, assigned |
| `/team/offers/`, `/team/offers/[id]/` | Offers and approvals | offer : view / create / approve. Salary needs the salary field grant |
| `/team/onboarding/` | KYC review and joining | kyc : view / approve; employee : create |
| `/team/templates/` | Message, letter and policy templates | template : view / edit / approve |
| `/team/reports/` | Hiring reports and exports | hiring : export |
| `/team/approvals/` | My approval queue | approval : view, self |
| `/team/admin/permissions/`, `/team/admin/departments/`, `/team/admin/automation/`, `/team/admin/audit/` | Permission editor with "preview as role", manager appointment, automation health, audit log | Super Admin only |
| `/apply/[token]/` | Public application form for one vacancy | Public, rate-limited, email or phone verified |
| `/candidate/` and sub-pages | Status, interviews, offer, signature, KYC upload, withdraw | Candidate session, own records only |
| `/api/team/**` | JSON for the Kanban, search, bulk actions, exports, file links | Same `authorize()` checks, returning 401 or 403 with `apiError` |
| `/api/webhooks/esign/` | Signature provider callback | Signature check on the raw body, `inbound_events` dedupe, `signature_events` uniqueness |

Later phases add `/team/my-day/`, `/team/tasks/`, `/team/calls/`, `/team/attendance/`, `/team/leave/`, `/team/me/`, `/team/manager/` (Phase 2); `/team/hr/`, `/team/marketing/`, `/team/finance/`, `/team/sales/` (Phase 4); `/team/owner/` (Phase 5). Phase 3 works inside the existing `/portal/**` routes and keeps every `/api/portal`, `/api/mobile/v1` and `/api/v1` contract unchanged.

## 4. Screens

One shell for the portal: navy sidebar on desktop, bottom navigation on phones, using the tokens in `brand.css`. A small set of shared pieces in `src/components/team/`: `ListPage` (search, filters, bulk actions, export, and the five states: loading, empty with a guided next action, error, unauthorized, success), `StatusPill` (always shows what happens next and who is responsible), `FormDraft` (autosave of drafts), `Stepper` (three steps at most), `SimulatedBadge` (labels every mock action). Keyboard navigation, labels, visible focus and AA contrast are checked on each screen; the existing orange button colour `#C94A0A` already meets 4.7:1 on white.

## 5. Automation engine

Built on the existing job queue. No new scheduler.

1. A service function changes a record and, in the same transaction, inserts a `domain_events` row.
2. After commit, a queue job `automation.dispatch` picks up undispatched events. A sweep in `scheduleSweeps()` catches any that were missed.
3. For each enabled rule that matches, the engine inserts an `automation_runs` row with a dedupe key of rule + event (or rule + record + time slot for schedules and deadlines). The unique key makes retries safe.
4. The action runs: notify, create task, assign owner, escalate, update a non-sensitive status, generate a document or report, or add to an approval queue. Actions can never approve anything.
5. The result is recorded. Failures appear on `/team/admin/automation/` with a retry button. Each rule has an on/off switch and editable timings.

Default rules, with the phase that delivers each:

| Rule | Trigger | Phase |
| --- | --- | --- |
| Application acknowledgement | application received | 1 |
| Interview reminders to candidate and panel | deadline before interview start | 1 |
| Scorecard-overdue nudge | deadline after interview end | 1 |
| Approval-pending escalation | deadline on approval due time | 1 |
| Offer expiry warning | deadline before offer expiry | 1 |
| KYC reminder | deadline on documents pending | 1 |
| Joining-day checklist creation | employee activated | 1 (creates checklist), 2 (tasks) |
| Recurring daily tasks | schedule | 2 |
| Overdue task escalation | deadline | 2 |
| Manager daily digest | schedule | 2 |
| Client shipment milestone notifications | existing tracking events (wraps what already runs) | 3 |
| NDR action deadline | deadline | 3 |
| Low wallet alert | wallet balance event | 3 |
| COD remittance statement | existing remittance event | 3 |
| Ticket SLA escalation | deadline | 3 |
| Lead follow-up reminder | deadline on `next_follow_up_at` | 4 |

Rules that wrap existing client behaviour (milestones, COD statement) will first be added in "observe" mode, where they log what they would do, so the existing sends are not duplicated.

## 6. Integration boundaries and mocks

| Boundary | Interface | Development behaviour | Production needs |
| --- | --- | --- | --- |
| Email | `TeamMailer.send()` wrapping the existing `deliver()` | Mock: stored in `team_notifications` as "simulated" and shown on screen | Resend key and a verified sender (already managed in Admin → API Keys & Services), then `team_delivery_mode = live` |
| WhatsApp | `TeamWhatsApp.sendTemplate()` wrapping the existing adapters | Mock, as above | Approved templates for each candidate message at the provider, then live mode |
| E-signature | `ESignProvider` (create request, parse and verify callback, fetch signed document) | `MockESign`: an on-screen "Simulate signature" step, labelled, that produces the same events | A provider account, API key, webhook secret and callback URL. Provider choice is open |
| Marketing lead intake (Phase 4) | Existing Meta Lead Ads webhook | Already has a demo path | Already documented in Admin |
| Payroll payout (Phase 4) | None. The system only prepares, approves and records. Money is paid outside the system and marked as paid with a reference | | A decision would be needed before any payout integration |
| Calendar and meeting links | A plain text field for the meeting link | | Optional later |

## 7. Tests

- **Unit**: transition table (every allowed and every blocked move), `authorize()` and scope filters, approval reset on edit, out-of-band detection, dedupe keys, employee code generation, template variable checks.
- **Integration** (Vitest with PGlite and the real migrations, the pattern already used in `src/server/support/tickets.test.ts`): route handlers and server actions called directly with a mocked session, including direct API calls for hidden salary and KYC fields, departmental isolation, self-approval, duplicate application, repeated and forged provider callbacks, duplicate joining click, manager replacement, notification failure and retry.
- **End-to-end**: one Vitest flow per major flow that drives the service layer from vacancy approval to first task and call. Browser checks (mobile width, keyboard) are done by hand in the browser pane during each phase and reported with what was checked. There is no browser test runner in the repository, and I am not adding one without your say-so (see `ASSUMPTIONS.md`).
- **Gates for every phase report**: `npm run typecheck` and `npm test`, with the real output. The repository has no linter, so no lint result will be claimed.
- Section 6 of the prompt is mapped scenario by scenario to test files in each phase report.

## 8. Rollback

- Every migration is additive: new tables, new nullable columns, new indexes. No existing column is dropped, renamed or retyped. No value is added to the `staff_role` enum.
- Each migration file gets a matching `migrations/rollback/00NN_name.down.sql` (drop the new tables and columns) that is documented and never run automatically.
- The `internal_portal` switch turns the whole portal off without a deploy.
- Code rollback is a revert of the phase branch merge.
- Because the live site deploys and migrates on every push to `main`, nothing from the portal branches is merged to `main` until you approve it.

## 9. Baseline of existing checks

Recorded in `ASSUMPTIONS.md` under "Baseline" once the run finished, so later phases can tell new failures from old ones.

## 10. Task breakdown

### Phase 1 — Foundation and Hiring Dashboard
1. Migrations 0082–0086 and `schema-team.ts`: permissions, engines, hiring. Rollback files.
2. `authorize()`, `requireTeam()`, scope filters, field grants with view logging, audit before/after/reason and the append-only trigger.
3. Permission editor, "preview as role", manager appointment and replacement, suspension, session revocation.
4. Domain events, automation engine, rules, runs, Automation health screen.
5. Notification service with mock providers, dedupe, retry, delivery status. File service with access logging.
6. Team shell and navigation; candidate shell.
7. Requisition → approval → vacancy → public application link.
8. Application form with verification, duplicate flagging, withdrawal, reference ID.
9. Pipeline (Kanban and table) on the single transition function. Candidate detail with tabs.
10. Interviews, panel, reminders, scorecards, HR decision.
11. Offers: templates, pay structure, perks, out-of-band flag, approval, freezing, versioning.
12. Offer PDF, candidate link, accept or decline, mock e-sign, event log, expiry, resend, revocation.
13. KYC and pre-joining: requirements, upload, review, correction, re-upload.
14. Joining: the single retry-safe activation action, deferred and no-show.
15. Approval queue and Hiring Dashboard with documented KPI counting rules.
16. Templates (messages, draft letters and policies with "pending legal review").
17. Synthetic seed for four departments and the scripted demo walkthrough.
18. Tests, transition table document, `phase-1-report.md`.

### Phase 2 — Daily work
My Day; tasks and recurring templates; round-robin by availability and workload; calls and follow-ups (reusing the CRM call log for Sales); attendance and leave with approvals; onboarding checklists from activation; self-service; manager view and digests; Add Staff workflow; tests and report.

### Phase 3 — Clients
Document today's flow for each item first; then client home "needs action today"; faster create-shipment defaults; courier recommendation rule; bulk fix-in-place; NDR deadlines; low-wallet alert and recharge reminder (never an automatic charge); ticket from any shipment with routing and SLA; help tips; first-run checklist linked to the Sales handoff; backward-compatibility tests on `/api/portal`, `/api/mobile/v1` and `/api/v1`; report.

### Phase 4 — Departments
HR, Marketing, Finance and Sales workspaces and the four cross-department flows, each with trigger, owner, SLA, shared data, retry path and audit events; payroll with maker-checker and owner release; tests and report.

### Phase 5 — Owner and launch
Owner dashboard; security review; performance pass on large lists; backup, restore and retention settings; logged exports; production readiness checklist for every mock; runbook; admin guide and role guides.
