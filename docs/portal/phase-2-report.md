# Phase 2 report: Professional daily working process

Date: 09 Dec 2026. Branch: `portal/phase-2`. Status: built, checked, committed, and pushed as its own branch (not `main`). **Stopped here for your review. Phase 3 has not been started.**

## Summary

- Every team member now lands on **My Day**: attendance, today's and overdue tasks, calls, approvals waiting on them, and announcements, with one tap to act.
- Tasks, calls and follow-ups, attendance, leave, employee self-service, the manager's view, repeating tasks, escalation, daily digests and the Add Staff workflow are built and tested.
- The full chain now runs end to end in one test: vacancy approval → application → interview → offer → signature → KYC → activation → **first assigned task and first call**.
- Nothing was merged, deployed or run against a non-local database. The branch was pushed to the remote on 09 Dec 2026 with your go-ahead, as `portal/phase-2` only. No real email, WhatsApp, SMS, payment or e-sign request was sent; all data is synthetic.
- Two defects were found in the browser check and fixed (see "Found and fixed"). One of them also affected Phase 1 screens.

## What was built

### Database (additive only)

[0085_team_daily_work.sql](../../migrations/0085_team_daily_work.sql) adds 16 new tables and changes no existing table: `task_templates`, `tasks`, `task_checklist_items`, `task_comments`, `task_attachments`, `calls`, `attendance_days`, `leave_types`, `leave_balances`, `leave_requests`, `announcements`, `employee_requests`, `employee_policy_acks`, `payslips`, `staffing_requests`, `team_digests`. It also switches on three automation rules that Phase 1 had created switched off. Drizzle definitions are in [schema-team.ts](../../src/server/db/schema-team.ts). Rollback: [0085_team_daily_work.down.sql](../../migrations/rollback/0085_team_daily_work.down.sql).

### Services (all permission checks are here, on the server)

| Area | File | What it does |
| --- | --- | --- |
| Shared | [core.ts](../../src/server/team/work/core.ts) | India-time and working-day helpers, team membership, "own record" checks |
| Tasks | [tasks.ts](../../src/server/team/work/tasks.ts) | Title, owner, priority, due date, time limit (SLA), checklist, files, comments, handover with a note; repeating templates (daily, weekly, monthly); automatic assignment by availability and workload; overdue escalation |
| Calls | [calls.ts](../../src/server/team/work/calls.ts) | Scheduled time, assignee, subject, outcome, notes; the next follow-up is created by itself. Prospect calls only for Sales, candidate calls only for HR |
| Attendance | [attendance.ts](../../src/server/team/work/attendance.ts) | Check-in and check-out, HR corrections with a note, exceptions for the manager, monthly inputs for Finance |
| Leave | [leave.ts](../../src/server/team/work/leave.ts) | Request → manager approves within their limit → HR decides exceptions → approved leave updates the balance and attendance |
| Onboarding | [onboarding.ts](../../src/server/team/work/onboarding.ts) | On activation: first-week task, policy acknowledgements, the manager's orientation task, a welcome call. Created once |
| Self-service | [selfservice.ts](../../src/server/team/work/selfservice.ts) | Profile, requests to HR, payslips, announcements |
| Add Staff | [staffing.ts](../../src/server/team/work/staffing.ts) | Manager asks for a new person (enters recruitment as a candidate) or a transfer (HR accepts, Super Admin approves, then the change is applied) |
| Manager | [manager.ts](../../src/server/team/work/manager.ts) | My Day data, team workload, late work, attendance exceptions, morning digest and end-of-day summary |
| Automation | [rules.ts](../../src/server/team/work/rules.ts) | Six rules: repeating tasks, overdue escalation, manager digests, onboarding, leave decision notice, transfer decision notice |
| Form actions | [work-actions.ts](../../src/server/team/work-actions.ts), [action-helpers.ts](../../src/server/team/action-helpers.ts) | One server action per button; plain messages back to the screen |

### Screens (under `/team/`)

| Screen | File |
| --- | --- |
| My Day (new home) | [page.tsx](../../src/app/team/(console)/page.tsx) |
| Tasks, task detail, repeating tasks | [tasks/](../../src/app/team/(console)/tasks/page.tsx), [tasks/[id]](../../src/app/team/(console)/tasks/[id]/page.tsx), [tasks/templates](../../src/app/team/(console)/tasks/templates/page.tsx) |
| Calls and follow-ups | [calls/](../../src/app/team/(console)/calls/page.tsx) |
| Attendance | [attendance/](../../src/app/team/(console)/attendance/page.tsx) |
| Leave | [leave/](../../src/app/team/(console)/leave/page.tsx) |
| My profile (profile, policies, requests, payslips) | [me/](../../src/app/team/(console)/me/page.tsx) |
| Announcements | [announcements/](../../src/app/team/(console)/announcements/page.tsx) |
| Team's day (manager) | [manager/](../../src/app/team/(console)/manager/page.tsx) |
| Add Staff: list, new, detail | [staffing/](../../src/app/team/(console)/staffing/page.tsx), [staffing/new](../../src/app/team/(console)/staffing/new/page.tsx), [staffing/[id]](../../src/app/team/(console)/staffing/[id]/page.tsx) |
| Employee requests (HR) | [requests/](../../src/app/team/(console)/requests/page.tsx) |
| Payslips (Finance) | [payslips/](../../src/app/team/(console)/payslips/page.tsx) |
| Hiring overview (the old home, moved) | [hiring/](../../src/app/team/(console)/hiring/page.tsx) |

Finance can download the month's attendance and leave as a file: `/api/team/export/?kind=payroll-inputs&month=YYYY-MM` ([route.ts](../../src/app/api/team/export/route.ts)).

### Existing files changed

- Portal files from Phase 1: permissions, navigation, strings, approvals (two new kinds: leave, transfer), automation, the approvals screen, the demo script.
- [next.config.ts](../../next.config.ts): one optional, local-only line (`NEXT_TURBOPACK_ROOT`). It does nothing unless that variable is set. It is needed to run this separate working folder locally.
- No customer, franchise or public page was changed.

## How to run it

The branch lives in its own folder, `C:\Users\j\Projects\vs-portal-phase-2`. Run these from that folder. They use a local practice database only; the demo script refuses to run if a real database address is configured.

```powershell
npm run db:migrate
```

```powershell
npm run team:demo
```

```powershell
$env:NEXT_TURBOPACK_ROOT = "C:/Users/j/Projects"; npm run dev
```

Then open `http://localhost:3000/admin/login/`. What the demo did, step by step, is in [demo-walkthrough.md](demo-walkthrough.md) (section 9 is Phase 2).

## Demo logins

Same synthetic people as Phase 1, all `@example.test`. Passwords are generated when the demo runs and written to `.data/team-demo-credentials.txt` in that folder (Git ignores it). They are not printed here.

| Role | Sign-in email | Good for seeing |
| --- | --- | --- |
| Department Staff, Sales | `sales.staff@example.test` | My Day with tasks, calls, leave, payslip |
| Department Manager, Sales | `sales.manager@example.test` | Team's day, giving tasks, repeating tasks, Add Staff |
| HR Manager | `hr.manager@example.test` | Leave exceptions, employee requests, accepting a transfer |
| Finance Manager | `finance.manager@example.test` | Payslips, attendance export |
| Super Admin | `admin@example.test` | Approving the transfer and the offer |
| Others | `admin.two@`, `hr.staff@`, `marketing.manager@`, `finance.staff@`, `interviewer@` (all `example.test`) | As in Phase 1 |

## Checks, as actually run (09 Dec 2026)

| Check | Result |
| --- | --- |
| Type-check (`tsc --noEmit`) | Passed, no errors (run again after the last fix) |
| Phase 2 acceptance tests ([work/flow.test.ts](../../src/server/team/work/flow.test.ts)) | 23 of 23 passed |
| Phase 1 acceptance tests ([hiring/flow.test.ts](../../src/server/team/hiring/flow.test.ts)), now extended to the first task and call | 20 of 20 passed |
| Migration tests | 3 of 3 passed |
| Whole suite (`vitest run`), all files in parallel | 149 files: 143 passed, **6 failed**. 1,054 tests: 1,019 passed, **8 failed**, 27 skipped |
| The 6 failed files, run again one at a time | 5 passed; `plans.test.ts` timed out in its setup step again |
| `plans.test.ts` run alone | 19 of 19 passed |
| Lint | Not run. The repository has no linter |
| Browser (end-to-end) test tool | Not run. The repository has none, and the rule is not to add one without asking |
| Whole flow through the real services (`team:demo`) | Ran to the end on a throwaway database |
| Rollback script 0085 | Ran cleanly on a throwaway database: 194 tables back to 178 |

About the 6 failures in the parallel run: they are existing tests outside the portal (weight, carriers, plans, rate studio, GST, mobile). All failures were timeouts, and each file passes when it is not competing with 148 others, so I read them as this computer being slow under load, not as something Phase 2 broke. I did not change those tests. The whole suite was run before the two browser fixes below; after the fixes I ran the type-check and the 46 portal tests again, not the whole suite.

### Browser check

Run on the local site against a throwaway demo database, port 3100.

| Signed in as | What I did | Result |
| --- | --- | --- |
| Sales staff | Opened My Day, Tasks, Calls, Attendance, Leave, My profile, Payslips tab, Announcements | All opened with the right data |
| Sales staff | Pressed "Done" on a task from My Day | Marked done in one tap |
| Sales staff | Pressed "Done" on a task with open checklist items | Refused with "Tick the 2 remaining checklist items first" |
| Sales staff | Opened Team's day, Payslips (Finance), Add Staff, Repeating tasks | All refused with the "You do not have access" page |
| Sales manager | Opened Team's day, Add Staff list and form, Repeating tasks | All opened; workload table showed the three Sales people |
| HR manager | Approved the long leave from Approvals | Approved (after the fix below) |
| HR manager | Accepted the transfer request | Moved to "Waiting for approval", responsible: Super Admin |
| HR manager | My Day at phone width (375 px) | Readable, buttons reachable, menu collapses |

Not clicked through in the browser (covered by the tests only): calls outcome form, leave request form, payslip upload and opening, Super Admin approval of the transfer, announcements form, attendance correction.

### Found and fixed during the browser check

1. **Buttons that share a form did not say which one was pressed.** On forms with several buttons (Approve / Send back / Reject, and similar), the server did not receive the choice, so "Approve" answered "Please give a reason". This affected 31 buttons, including Phase 1 screens (approvals, candidate actions, document review, the candidate's accept/decline of an offer). Fixed with one small shared button, [ChoiceButton.tsx](../../src/components/team/ChoiceButton.tsx), used in all 31 places. I confirmed the fix in the browser on Approvals only; the other 30 use the same component but were not each clicked.
2. **Team's day showed new people as "absent yesterday".** People who had never used attendance before were flagged. Now only someone who was already using attendance is flagged for a missed day. A test covers it.

### What the 23 Phase 2 tests cover

Permissions for daily work; a manager assigns only inside their team; other departments and colleagues cannot open a task; checklist before done; comments and files; handover with a note and an audit entry; automatic assignment by workload; people on leave are skipped; check-in and check-out once a day; HR-only attendance correction; leave to the manager, no self-approval, balance and attendance updated; long leave goes to HR only; inputs reach Finance and nobody else; prospect calls to Sales, candidate calls to HR, each person sees only their own; "no answer" creates exactly one follow-up; repeating tasks once per period and never twice; overdue escalation once a day to owner and manager; one morning and one evening digest per manager; requests to HR; payslips visible only to the person and to Finance with the salary grant and the second step, every opening recorded; announcements reach the right people; a transfer changes nothing until HR accepts and the Super Admin approves; a new hire enters recruitment as a candidate; onboarding creates the first task and call once; My Day shows only a person's own work.

## Assumptions

19 new entries, P2-1 to P2-19, in [ASSUMPTIONS.md](ASSUMPTIONS.md). The ones most worth your eye:

- P2-1: working days are Monday to Saturday and there is no holiday calendar yet.
- P2-2: 12 casual and 12 sick leave days a year, no pro-rating, no carry-forward.
- P2-3: a manager may approve up to 5 working days of leave; anything else goes to HR.
- P2-15: payslips are files Finance uploads. Calculating pay is Phase 5.

No questions were needed for this phase.

## Known gaps

- No holiday calendar (P2-1) and no pro-rating or carry-forward of leave (P2-2).
- Calls are not linked to the existing CRM leads and store no phone numbers (P2-7).
- Attendance is by button press. There is no location or device check.
- The digest reaches the manager through the same staff message system as Phase 1 and is shown on Team's day. There is no WhatsApp digest; portal WhatsApp stays simulated until templates are approved.
- On Team's day, a manager sees "Leave waiting" for a team member even when that leave is with HR to decide. It is information only; the manager cannot decide it.
- Repeating tasks, escalations and digests depend on the background job runner. In the local demo they run when the demo script or a page action triggers a round.
- The short Phase 2 forms (task, call, leave, request) do not autosave drafts.
- The local preview needs `NEXT_TURBOPACK_ROOT` because this folder shares its packages with the main folder. This is a local matter only.

## Production configuration required

Nothing here has been done. With the `internal_portal` switch off, deploying this code changes nothing for anyone.

1. Everything in the Phase 1 list still applies (migrations 0083 and 0084, the `internal_portal` switch, `APP_ENCRYPTION_KEY`, `APP_URL`, delivery mode, WhatsApp templates, e-sign provider, job runner).
2. Run migration 0085 on the production database. This needs your explicit go-ahead.
3. The background job runner must be running, or repeating tasks, escalations and digests will not fire.
4. Set each person's reporting manager (Admin → People). Leave approval and escalation go to that manager; a person with no manager goes to HR.
5. Decide who in Finance gets the salary grant, so they can add and open payslips.
6. Confirm the leave numbers and working days (P2-1 to P2-3) before real use.
7. Task attachments and payslips use the same portal file storage as the Phase 1 documents. No new keys are needed.

## Rollback

- **Fastest:** set `internal_portal` to off. Every `/team/` page stops and the background rules do nothing. The rest of the site is unaffected.
- **Code:** Phase 2 is one commit on `portal/phase-2`. Reverting that commit returns the portal to Phase 1.
- **Database:** run [0085_team_daily_work.down.sql](../../migrations/rollback/0085_team_daily_work.down.sql). It removes the 16 Phase 2 tables, the Phase 2 permission rows and open leave/transfer approvals, and switches the Phase 2 rules off. It deletes all Phase 2 data, so take a backup first. Phase 1 tables are not touched.

## Where the code is

- Branch `portal/phase-2`, pushed to the remote on 09 Dec 2026 (commit `708c398`), not merged. Folder: `C:\Users\j\Projects\vs-portal-phase-2`.
- It is built on the current live code (`main` at `8e7a750`) plus the two Phase 1 commits. Because `main` had gained new migrations, the Phase 1 migrations are numbered 0083 and 0084 on this branch (P2-18). The pushed `portal/phase-1` branch is unchanged.
- Not merged to `main` (your decision Q2).

## Waiting for you

1. Review this report and section 9 of the demo walkthrough.
2. Say whether to start Phase 3. I will not start it on my own.
