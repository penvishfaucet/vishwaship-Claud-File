# Assumptions and questions

Reversible choices I made so work can continue. Tell me if any is wrong and I will change it. Questions that need your decision are at the end.

## Assumptions (Phase 0)

| # | Assumption | Why | Easy to change? |
| --- | --- | --- | --- |
| A1 | The internal portal lives at `/team`, separate from `/admin` (operations console), `/portal` (clients) and `/franchise` | The prompt asks for its own navigation, dashboard and permission boundary | Yes, a folder rename |
| A2 | Employees sign in with the existing staff login. New employees get no legacy staff role, so they cannot open `/admin` unless the Super Admin also gives them one | Reuses auth, and avoids changing the `staff_role` database enum | Yes |
| A3 | Candidates are a new kind of user (`candidate`) with their own area `/candidate` and sign in with a one-time code by email or WhatsApp, no password | Simple on a phone; reuses the existing one-time-code table | Yes |
| A4 | On joining, the candidate's verified email and mobile become the employee's staff login. The candidate account stays as a read-only record and is linked to the employee, so there is one employee and no duplicate staff user | The prompt says "links the candidate account (no duplicate user)" | Yes |
| A5 | Permissions move to database tables for the portal only. The six existing `/admin` roles and their hard-coded matrix are left exactly as they are. The existing `owner` role is treated as Super Admin | "Extend, never break" | Yes |
| A6 | Portal messages default to **mock** delivery everywhere, including production, until a Super Admin switches `team_delivery_mode` to live | The repository can hold live Resend and WhatsApp keys; the prompt forbids real sends | Yes, one setting |
| A7 | The whole portal is behind an `internal_portal` switch that is off by default | The live site deploys on every push to `main` | Yes |
| A8 | New tables go in `src/server/db/schema-team.ts`, re-exported from the existing schema file. Migrations stay hand-written and idempotent, numbered from 0083, each with a documented down script that is never run automatically | Matches the convention used since migration 0045 | Yes |
| A9 | No new tooling: no ESLint, no Playwright. Phase gates are type-check and the Vitest suite. "End-to-end" tests are Vitest flows through the service layer and route handlers; browser checks are done by hand and reported | The repository has neither tool, and the ground rules say not to add frameworks | Yes, if you want either added |
| A10 | Portal screens are in plain English, with every string in `src/lib/team/strings.ts` so Hindi can be added later. Existing Hinglish labels in the Sales screens are not changed | There is no i18n library in the repository | Yes |
| A11 | The e-signature provider is undecided. Phase 1 ships a provider interface and a clearly labelled mock | No e-sign integration exists | Yes |
| A12 | Payroll and payouts are prepared, approved and recorded in the system, and paid outside it. The system never moves money | "Nothing is paid or released without recorded approval"; no payout integration exists | Needs a decision before any change |
| A13 | Employee attendance uses explicit check-in and check-out. The existing Team Live presence data is shown beside it as supporting information only | Presence measures screen activity, not attendance | Yes |
| A14 | For Sales, the new calls and follow-ups screen reads and writes the existing CRM call log, so there is one call history | Avoids duplicating a working feature | Yes |
| A15 | Dates are shown as DD MMM YYYY in Asia/Kolkata and money in INR, stored as paise | Matches the prompt and the existing schema | — |
| A16 | Phase 0 documents sit on the current branch, `fix/wa-delivery-failure-reason`, as you chose. They are new files only and are not committed | Your choice in this session; Git also could not run (see below) | Yes |

## Things I could not do

- **Git does not run on this machine in this session.** Every command fails with `BUG (fork bomb)` because the Git for Windows install is missing its core program. I could not check for uncommitted changes, commit, or create a branch. Phase 1 needs Git working, because the ground rules require a feature branch per phase. Reinstalling Git for Windows should fix it.
- I did not open `.env.local` or `.env.production`, because they hold secrets. Configuration facts come from `.env.example` and the docs.
- I did not start the app or touch any database in this phase.

## Baseline of existing checks (before any portal code)

Run on 08 Dec 2026 on the untouched checkout (branch `fix/wa-delivery-failure-reason`), before any portal code.

| Check | Result |
| --- | --- |
| Type-check (`tsc --noEmit`) | Passed, no errors |
| Tests (`vitest run`) | **Failed.** 144 test files: 130 passed, 14 failed. 996 tests: 947 passed, 22 failed, 27 skipped. The run took 15.5 minutes |
| Lint | Not run. The repository has no linter |

Files with failures: `weight/weight`, `weight/shipmozo-panel`, `weight/inbound`, `carriers/carriers`, `gst/gst` (5), `store/dispatch` (2), `store/pnl` (4), `orders/orders-view`, `orders/create-form` (2), `orders/admin-view`, `ndr/ndr`, `crm/leads` (2). Two more files, `plans` (19 tests) and `mobile/mobile` (8 tests), had every test skipped, which is how Vitest reports a failed setup step.

15 of the 22 failures are "Test timed out in 5000ms". The other 7 are failed assertions in `gst`, `store/dispatch`, `store/pnl` and `crm/leads`; these may follow from an earlier timed-out step in the same file, or may be real. I have not confirmed either. The likely cause of the timeouts is this PC being slow while many in-memory databases apply the 82 migrations at once. Re-running the 14 files one at a time would settle it; I have not done that.

Consequence for later phases: "the existing test suite passes" is not true today. Each phase report will compare against this list, so new failures can be told from old ones.

## Decisions by the owner (08 Dec 2026)

| # | Question | Decision |
| --- | --- | --- |
| Q1 | MFA | Option (a): everyday sign-in is unchanged. A second step is required only before sensitive actions: viewing salary, KYC or bank details, changing permissions, approving offers, releasing payroll |
| Q2 | Reaching production | Portal code stays on its own branch and is not merged to `main` without the owner's approval. Phase 1 is built on a new branch, `portal/phase-1` |
| Q3 | Approval limits | Every offer and every payroll release needs the owner's approval. An offer above the salary band also needs a written reason. No lower limit for managers was given, so none is set |
| Q4 | Employee documents and retention | Mandatory documents: PAN, Aadhaar (only the last four digits visible), bank proof, photo, address proof, highest education certificate, relieving letter where applicable. Data of rejected or withdrawn candidates is kept for 180 days. Both remain editable settings |
| Q5 | Existing staff | Option (a): create employee records and department memberships for current staff automatically. Mapping: `sales` → Sales, `finance` → Finance, `owner` → Super Admin. Staff with `operations`, `support` or `readonly` get an employee record with no department; the owner assigns one later |

## Questions for you (Phase 0)

These are hard to undo, or involve money, legal wording or company policy.

1. **MFA.** On 24 Nov 2026 you switched off the authenticator-app step for all staff. This prompt asks for MFA for privileged roles. Which do you want?
   - (a) Recommended: no change to everyday sign-in, but a second step (authenticator app or one-time code) before sensitive actions only: viewing salary, KYC or bank details, changing permissions, approving offers, releasing payroll.
   - (b) Authenticator app required at sign-in for Super Admin, HR Manager and Finance Manager.
   - (c) Keep MFA off.

2. **Reaching production.** Pushing to `main` redeploys the live site and runs database migrations automatically. I propose that portal phases stay on their own branches, behind the off-by-default `internal_portal` switch, and that nothing is merged to `main` until you say so for each phase. Is that right? And for Phase 1, should I create a new branch `portal/phase-1` (as the ground rules say), or keep working on the branch that is checked out?

3. **Approval and money limits.** My defaults: every offer needs your approval as Super Admin, whatever the salary; an offer above the vacancy's salary band is flagged "out of band" and also needs a written reason; every payroll release needs your approval (threshold ₹0). Do you want any amount below which an HR Manager or Finance Manager can approve alone?

4. **Employee documents and retention.** Which pre-joining documents are mandatory? My default list: PAN, Aadhaar (stored with only the last four digits visible), bank proof (cancelled cheque or passbook page), photo, address proof, highest education certificate, last employer's relieving letter where applicable. How long should the documents and data of rejected or withdrawn candidates be kept before deletion? My default is 180 days. This is a legal and policy matter, so I will not guess the final wording.

5. **Existing staff.** You already have staff users with the six `/admin` roles, including the sales team. Should Phase 1 create employee records and department memberships for them automatically (for example, every `sales` user becomes Sales department staff), or should existing staff stay as they are until you add each one yourself? Automatic mapping changes what people can see, so I will not do it without your approval.

## Assumptions (Phase 1)

Each of these is reversible. Tell me if any should be different.

| # | Assumption | Why | How to change it |
| --- | --- | --- | --- |
| P1-1 | The salary band of an opening is visible to anyone who may edit hiring requests (department managers, HR). The salary inside an offer is a protected field | A manager who raises a request has to state the band | Move the band behind the salary grant |
| P1-2 | The second step before sensitive actions is a one-time code by email, valid for 15 minutes in that session. The authenticator-app path exists in code but nobody has it set up | You switched the authenticator app off on 24 Nov 2026 | Staff can enrol an authenticator app later; the code already prefers it |
| P1-3 | When the second step is asked for, the person confirms and then repeats the action they were doing | Simpler and safer than replaying a form | Replay the action automatically |
| P1-4 | HR Staff work only on applications assigned to them and cannot reject a candidate. HR Manager and the department's manager can | "A named human must approve rejections" | Edit the matrix in Admin → Permissions |
| P1-5 | Finance Manager and Finance Staff cannot raise hiring requests unless they are also a department's manager | Hiring requests belong to the department manager | Give the Finance Manager role `requisition.edit` |
| P1-6 | Nobody can approve their own request, including the Super Admin. A second Super Admin (or a delegate) must approve it | Section "Humans decide" | Not recommended to change |
| P1-7 | Data of rejected or withdrawn candidates is marked with a "delete after" date (180 days). Deletion itself is done by hand for now; no automatic deletion job runs | Automatic deletion is hard to undo | Add the job in a later phase after you confirm the wording of the notice |
| P1-8 | A default interview scorecard (role skills, communication, ownership, team fit; 1 to 5) is created the first time an interview is scheduled | No scorecard was specified | Edit in Templates |
| P1-9 | Only 7 of the 16 automation rules are switched on (the hiring ones). The 9 for later phases exist but are off and do nothing | Their screens do not exist yet | Switch on in the phase that builds them |
| P1-10 | Offer letters are signed through a mock e-sign provider. The signature record is marked "simulated" and the letter says so | No e-sign provider is contracted | See the production list in the Phase 1 report |
| P1-11 | Portal WhatsApp messages are simulated even in live mode, because the templates are not approved with Meta | Sending unapproved templates fails | Register the templates, then connect the provider |
| P1-12 | The first Super Admin is the existing `owner` staff user (Q5 mapping). In the local demo it is inserted directly | Someone must hold the first role | Admin → People |
| P1-13 | A new employee gets the "Department Staff" role in the opening's department and nothing else | Least access | Admin → People |
| P1-14 | A candidate's email and mobile number are shown only to people who may edit applications (HR and Super Admin). Interviewers and department managers see "Kept with HR" | They do not write to candidates; least access | Show contact to department managers too |

## Assumptions (Phase 2)

Each of these is reversible. No questions were needed for this phase; tell me if any should be different.

| # | Assumption | Why | How to change it |
| --- | --- | --- | --- |
| P2-1 | Working days are Monday to Saturday. There is no holiday calendar yet, so a public holiday counts as a working day | No calendar was given | Add a holiday list (small change) |
| P2-2 | Each person gets 12 casual and 12 sick leave days a year, plus unpaid leave. No pro-rating for people who join mid-year and no carry-forward | Simple, common starting point | Change the numbers in the leave types table; pro-rating is a later change |
| P2-3 | A manager may approve leave of up to 5 working days for their own team. Longer leave, leave that starts in the past (at most 7 days back), leave that exceeds the balance, and leave of a person with no manager go to the HR Manager | "Manager approval within delegation, HR exceptions" | Two numbers in `src/server/team/work/leave.ts` |
| P2-4 | Check-out less than 4 hours after check-in counts as a half day. A person who has not checked in by 11 AM on a working day shows under attendance exceptions for the manager; it is not a penalty | Needed some rule | Numbers in `attendance.ts` |
| P2-5 | Only HR can correct attendance, never their own, and a note is required. Managers can see their team's attendance but not change it | Attendance feeds pay | Edit the matrix in Admin → Permissions |
| P2-6 | Attendance, leave and requests are kept against the staff login, not the employee record, so that you and older staff without an employee record can use them too | Q5: existing staff | None needed |
| P2-7 | Calls keep a contact's name only, never a phone number, and do not write into the existing CRM leads | No copies of customer data; existing CRM must keep working exactly as before | Link calls to CRM leads in a later phase |
| P2-8 | Prospect calls can only be given to Sales department members; candidate calls only to HR. Each person sees only calls assigned to them; a manager sees their own department's | Phase 2 scope | Permission matrix |
| P2-9 | "No answer" and "call back" create the next follow-up by themselves on the next working day at the same time. Other outcomes create one only if a date is given | Phase 2 scope | `calls.ts` |
| P2-10 | Automatic assignment picks, among the department's staff who are not on approved leave that day, the person with the fewest open tasks, then the one who was given work longest ago. The manager is not in the pool | "Round-robin by availability and workload" | `pickAssignee` in `tasks.ts` |
| P2-11 | An overdue task is escalated to its owner and the manager once a day for up to 3 days. A task cannot be marked done while its checklist has open items | Avoid repeated nagging | Rule settings in Admin → Automation |
| P2-12 | Managers get a digest at 9 AM and an end-of-day summary at 7 PM on working days, through the same staff message system as Phase 1 | Phase 2 scope | Rule settings |
| P2-13 | Through Add Staff a manager can ask only for the "Department Staff" or "Interviewer" role. A transfer needs HR to accept it and then the Super Admin to approve it; nothing changes before that | "Any permission change needs a named human" | `REQUESTABLE_ROLES` in `staffing.ts` |
| P2-14 | A new hire through Add Staff enters recruitment as an ordinary candidate on an already approved opening. Every hiring gate (interview, offer approval, signature, documents) still applies | "HR handling activation gates" | None recommended |
| P2-15 | Payslips are files that Finance uploads. To upload or open another person's payslip, Finance needs the salary grant and the second sign-in step, and each opening is recorded. Calculating pay is Phase 5 | Payroll is Phase 5 | Replaced in Phase 5 |
| P2-16 | Policies a candidate accepted before joining are carried over; the new employee is asked only for the ones still missing | Do not ask twice | None needed |
| P2-17 | One role has one scope per permission. "Own record" access (my task, my call, my leave) is checked separately from department access | Keeps the matrix simple | None needed |
| P2-18 | Phase 2 is built on the current live code (`main`) plus the Phase 1 commits, on branch `portal/phase-2`. The two Phase 1 migrations were renumbered 0083 and 0084 because `main` had gained new migrations; Phase 2 is 0085 | `main` moved while Phase 1 waited | The Phase 1 branch is kept unchanged for reference |
| P2-19 | The old portal home (hiring overview) moved to Hiring → Overview; the portal home is now My Day for everyone | "My Day home for every employee" | Navigation in `TeamShell.tsx` |

## Phase 3 — easy daily work for clients

| # | Decision | Why | How to change |
|---|---|---|---|
| P3-1 | Everything is additive: one migration (0086) with new nullable columns on tickets and two new tables. No existing column, price rule or API field changed | "Extend, never break" | Rollback file `migrations/rollback/0086_client_daily_work.down.sql` |
| P3-2 | New client-visible screens (Today strip, Get-started card, help tips, Recommended mark, Daily work settings) sit behind one switch, `client_daily_work`. Off by default in production, on by default on a local machine | Owner sees it before clients do | Set pricing_settings key `client_daily_work` to `{"on":true}` |
| P3-3 | The recommended courier only decides which offer is marked and selected first. Prices, margins and the cheapest-first order are not touched. Default rule is cheapest, which is today's behaviour | Protect profit; the owner earlier asked for cheapest-first | Client changes the rule under Daily work settings |
| P3-4 | "Best delivery rate" uses the client's own delivered vs returned parcels in the last 90 days and needs at least 20 parcels for a courier; otherwise it falls back to cheapest and says so | A rate from 3 parcels is noise | `MIN_SAMPLE` in `src/lib/client-daily.ts` |
| P3-5 | Low-wallet alert and NDR time-limit reminders are in-portal Alerts only: no SMS, WhatsApp or email, and never a charge or automatic recharge | Brief says "no automatic charging"; no real messages in development | Add a channel later through the existing notification providers |
| P3-6 | Low-wallet alert is off until the client sets a level. Reminder at most once a day; NDR reminder once per case, 24 hours before the time limit | No noise for clients who did not ask | `runClientReminders` in `src/server/portal/daily.ts` |
| P3-7 | Ticket routing by category: recharge → Finance, urgent, reply in 2 h; lost/damaged → Operations, urgent, 4 h; pickup, reattempt, return, order edit → Operations, high, 4 h; shipment and technical → 8 h; billing, POD, account → 24 h. Hours are clock hours, not working hours | A simple first rule the team can keep | `routeTicket` in `src/lib/client-daily.ts`. **Owner may want different hours** |
| P3-8 | Routing fields are filled for every new ticket even when the switch is off; they are only shown to the client when it is on | Staff benefit at once; harmless to clients | None needed |
| P3-9 | First-run checklist has four steps (KYC, pickup address, wallet, first shipment), ticked from real account data, never by hand | Cannot go out of date | `CHECKLIST_STEPS` in `src/lib/client-daily.ts` |
| P3-10 | The Sales handoff record is the existing Sales owner on the account plus a note in the new `client_checklists` table, written by staff with the `customers.write` permission and audited. The client sees the note | Brief: "linked to the Sales handoff record" | Staff edit it on the customer's KYC tab |
| P3-11 | No menu entry was added for Daily work settings; it is reached from the Today strip | The menu is fixed text and would show a dead link while the switch is off | Add to `src/components/portal/nav.ts` once the switch is on for good |
| P3-12 | Bulk "Fix this row" and weight-dispute photo upload are not behind the switch | They only add an optional way to do an existing action and change nothing unless used | None needed |
| P3-13 | Dispute photos: JPG, PNG, WebP or PDF, 5 MB each, up to 5, in private storage; opened only by that client or by staff who may see shipments | Same limits as recharge screenshots | `src/app/api/portal/disputes/[id]/evidence/route.ts` |
| P3-14 | Tracking sync, branded tracking page, buyer notifications, COD statements, invoices and reports already meet the brief and were documented, not rebuilt | "Extend, never duplicate" | See `docs/portal/phase-3-today.md` |
| P3-15 | Phase 3 is built on Phase 2 plus the current live code (`main` merged in), on branch `portal/phase-3` | Later phases build on earlier ones | None needed |

## Phase 4 — department workspaces

| # | Decision | Why | How to change |
|---|---|---|---|
| P4-1 | Database changes are additive only: 15 new tables and 14 new optional columns on `crm_leads` (migration 0087). No existing table is changed in a breaking way | Ground rule | `migrations/rollback/0087_team_departments.down.sql` |
| P4-2 | A department workspace opens only for members of that department (plus the Super Admin), and every action is also checked against the person's permission on that record | Departmental isolation, also for direct calls | `src/lib/team/permissions.ts`, Team → Admin → Permissions |
| P4-3 | Sales works on the existing CRM leads (`crm_leads`); nothing is copied. The old `/admin/crm` screens are unchanged and show the same leads | "Extend, never duplicate" | `src/server/team/dept/sales.ts` |
| P4-4 | Creatives are approved by the Marketing manager (named person, not "any department manager"); the manager's own creative goes to the Super Admin | Nobody approves their own work; another department's manager must not decide | `src/server/team/dept/marketing.ts` |
| P4-5 | Campaign budget: Finance Manager decides up to ₹5,000 per request, the owner above it. Spend can be recorded only up to the approved budget | Protect profit; small amounts should not wait for the owner | Setting `team_departments.budgetOwnerAbovePaise` |
| P4-6 | Expense claims: the person's own manager approves; with no manager, Finance; above ₹10,000 the owner. A bill is required above ₹500. Claims up to 90 days back | Common practice; owner decides larger amounts | Setting `expenseOwnerAbovePaise`; `src/server/team/dept/finance.ts` |
| P4-7 | Bills to pay: recorded by Finance, approved by the Finance Manager; above ₹25,000, or when the Finance Manager recorded it, the owner approves | Maker and approver are always two people | Setting `payableOwnerAbovePaise` |
| P4-8 | Standard margin is taken as 25% and the floor as 15%. A quote below 25% needs an approved rate exception; Finance decides down to 15%, the owner below 15% | Protect profit. Please confirm these two numbers (see report) | Settings `standardMarkupBps`, `ownerRateFloorBps` |
| P4-9 | An approved rate exception changes NO price by itself. The owner is told and sets the client's rate in the existing Admin pricing screen | Pricing is money and policy; it stays a human action in one place | `tellRateDecision` in `src/server/team/dept/sales.ts` |
| P4-10 | A quote is the offer in words plus its margin. "Send" only records that the salesperson sent it; the portal sends nothing to a prospect | No real messages are sent from the portal; rate lists already have their own approved channel | `src/server/team/dept/sales.ts` |
| P4-11 | Payroll for a month = yearly salary ÷ 12 × payable days ÷ working days (Sundays excluded), from the attendance HR confirmed. Manual adjustment per line with a note. PF, ESI, professional tax and TDS are not calculated | Statutory rules need the accountant's input; a wrong deduction is worse than none | `preparePayroll` in `src/server/team/dept/finance.ts` |
| P4-12 | Payroll needs three different people: maker, checker, and the owner's release with a second confirmation. Every release goes to the owner (your Q3 answer), whatever the amount | Owner decision of 08 Dec 2026 | `checkPayroll` and the `payroll_run` approval handler |
| P4-13 | Nothing is paid by the portal. Payroll, expenses and bills are marked paid by Finance with a bank reference, and only after the recorded approval | Plan: no payout integration | `markPayrollPaid`, `markExpensePaid`, `markPayablePaid` |
| P4-14 | Payroll amounts are stored encrypted and never written to the audit log or notifications. Without the salary grant a person sees names and days but no amounts; each look at amounts is logged | Salary is a protected field | Team → Admin → People (field grants) |
| P4-15 | Payslips are created by the portal after the owner's release (one PDF per person, private storage). They show monthly pay, pay for payable days, adjustment and net pay | Brief: payslips | `generatePayslips` |
| P4-16 | Carrier invoice reconciliation, COD reconciliation and client billing stay in the existing Admin console. Finance gets a read-only summary and margin report in the team portal | These already work and move real money; rebuilding them would risk profit | `financeOverview`; see report, known gaps |
| P4-17 | Margin report = booked price less courier cost on confirmed bookings, by month and courier, before weight corrections and GST | Read-only view of existing shipping data | `financeOverview` |
| P4-18 | Lead intake uses the existing Meta lead-form connection. In practice mode Marketing can add one clearly labelled simulated lead; that button is refused in live mode | "Mocked until configured" | `simulateIntake` in `src/server/team/dept/marketing.ts` |
| P4-19 | A lead is never two leads: de-duplicated by mobile (existing CRM rule), and by email when there is no mobile. First touch keeps the attribution. A source the system does not recognise is stored as "unknown", never guessed | Brief: dedupe and unknown-source handling | Table `lead_sources` |
| P4-20 | Time limits: first call on a handed-over lead 2 hours; rate exception decision 24 hours; payroll prepared within 48 hours of HR's confirmation. A late handoff is told to the manager once | Reasonable defaults | Setting `team_departments` |
| P4-21 | Probation length comes from the signed offer, else 3 months. "Do not confirm" only starts an exit request that HR must approve | Humans decide | Setting `probationMonths` |
| P4-22 | An exit is approved by the HR Manager (by the Super Admin when the HR Manager started it). Completing it, on or after the last working day, moves open tasks, calls, leads and pending approvals to the handover person and closes the person's portal roles. The staff login itself is not deleted | Access must end with the job; deleting a login is hard to undo | `completeExit` in `src/server/team/dept/hr.ts` |
| P4-23 | A person can record only their own resignation. Any other kind of exit is started by their manager or HR | Protects people from mistakes | `requestExit` |
| P4-24 | A won account is handed over as a note plus the discovery answers. The client still creates their own account at sign-up; the note is attached to it by itself (Phase 3 Get-started card) | Existing client onboarding stays as it is | `handoffWon`, `linkHandoffs` |
| P4-25 | The Phase 1 placeholder rule "Lead follow-up reminder" is switched on by migration 0087 unless an admin changed it. Six more rules were added; none of them approves, releases or pays | Automation prepares, humans decide | Team → Admin → Automation |
| P4-26 | "My expenses" is open to every team member. HR, Marketing, Sales, Finance and Handoffs appear in the menu only for people who may open them | Ease of use | `src/components/team/TeamShell.tsx` |
| P4-27 | Two Phase 2 tests failed when run after 3 PM India time (a test fault, not a product fault). The test was corrected in this phase | Honest test results at any hour | `src/server/team/work/flow.test.ts` |
| P4-28 | Phase 4 is built on Phase 3 plus the current live code (`main` merged in), on branch `portal/phase-4` | Later phases build on earlier ones | None needed |
| P4-29 | A salary for existing staff (or a change of salary) is proposed by an HR person who holds the salary grant and takes effect only when the owner approves it with a second confirmation. Nobody can propose or approve their own. The amount is stored encrypted and is not in the approval row or the audit log | Compensation needs a named human approval (your Q3); found in the browser check that payroll had nothing to prepare for existing staff | `proposeSalary` in `src/server/team/dept/hr.ts`; table `salary_changes` |
| P4-30 | A quote below the standard margin cannot be marked as sent, and its button is hidden, until its rate exception is approved | Protect profit | `sendQuote` in `src/server/team/dept/sales.ts` |

## Phase 5 — owner dashboard, hardening and launch readiness

| # | Decision taken | Easy to change? |
|---|---|---|
| P5-1 | The Owner dashboard and "Data and downloads" are for the Super Admin only by default. A manager given the dashboard sees only parts and rows they could already see | Yes, Admin → Permissions |
| P5-2 | A person may make 20 downloads a day, with at most 5,000 rows in a file | Yes, Admin → Data and downloads |
| P5-3 | Old candidate data is removed only when a Super Admin presses the button, with a reason and the second step; at most 200 people at a time; never automatically | Yes |
| P5-4 | Removal blanks who the person was and deletes files and notes, but keeps the fact and result of the application so hiring numbers stay correct | Not after it is used |
| P5-5 | On the live site a confirmation code is always emailed and never shown on screen, even in practice mode | Should not be changed |
| P5-6 | Only a Super Admin can switch messages between practice and live, and live can be switched on only on the live site | Yes |
| P5-7 | Long lists stop at a fixed number (500 people, 1,000 creatives or budgets, 60 payslips) | Yes |
| P5-8 | The top bar shows the existing Vishwaship logo with "Team" or "Careers" beside it | Yes |

## Staff sign-up by link

| # | Assumption | Can be changed? |
|---|---|---|
| SU-1 | A sign-up link is for one person and works for 14 days. Its fingerprint is used to check it, and an encrypted copy is kept so the same link can be shown and emailed again (earlier emails keep working). "Make a new link" replaces it and the old one stops | Yes (days) |
| SU-2 | The HR Manager and the Super Admin may send links. Only the Super Admin may open documents, approve, send back or decline, each after the second step | Yes, Admin → Roles |
| SU-3 | Nothing can be filled in before the mobile number is confirmed by OTP. On the live site the OTP is an SMS through the same "Login with Mobile OTP" (Firebase) service the website uses; if that service is off, no SMS can be sent and the form cannot be started | Needs the service on |
| SU-4 | Only the last 4 digits of Aadhaar are typed and stored. PAN, bank account and all other answers are stored encrypted; documents are private files | Should not be changed |
| SU-5 | The staff agreement (version 1) is a careful draft, not legal advice. A labour lawyer in your state should read it once before it is used with real staff. Probation (3 months), notice (30 days; 7 in probation) and place can be changed in the setting `team_staff_agreement` | Yes |
| SU-6 | Signing = typing the full name after the mobile OTP, with date, time, network address and a fingerprint of the exact text kept, plus a PDF copy. This is an electronic contract under the IT Act 2000, not an Aadhaar eSign | Yes, later |
| SU-7 | Salary, working days, weekly off and timing are decided by the owner at approval and sent to the person as "Appointment Terms", which the agreement makes part of itself. The salary is stored encrypted and is not written to the audit log | No |
| SU-8 | Approval creates the staff login (person sets their own password from a 72-hour link), the employee record, the Department Staff role, the salary on record and the bank details together | Role can be changed after |
| SU-9 | The staff joining emails (link sent, form received, correction needed, approved, declined) are really sent on the live site even while the portal is in practice mode, because a named person sends each one on purpose. All other portal messages still follow the practice/live switch | Yes |
| SU-10 | A person under 18 cannot complete the form. An email or mobile already used by a staff login or another submitted form is refused | No |
