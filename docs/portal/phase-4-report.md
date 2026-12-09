# Phase 4 report: Department workspaces

Date: 09 Dec 2026. Branch: `portal/phase-4` (local; built on Phase 3 plus the current live code). Status: built, checked and committed locally. **Not pushed, not merged, not deployed. Stopped here for your review. Phase 5 has not been started.**

## Summary

- Four workspaces were added to the team portal: **HR**, **Marketing**, **Sales** and **Finance**, plus **My expenses** for everyone and a **Handoffs** page that shows work passing between departments.
- Each workspace opens only for its own department. This is checked on the server for every screen and every action, not only in the menu.
- **Nothing is paid, sent or priced by the portal.** Payroll, expenses and bills are prepared, approved by a named person, and then marked as paid by Finance with a bank reference. Quotes are only recorded as sent. An approved rate exception changes no price by itself.
- **Payroll needs three different people**: one prepares, a second checks, and the owner releases it with a second confirmation. Every release goes to the owner, as you decided.
- Salary amounts are stored encrypted, hidden from anyone without the salary grant (also when the service is called directly), and never written to the audit log.
- **Salary on record**: payroll includes only people with an approved salary. People hired through the portal get it from their signed offer. For existing staff, HR enters it once under HR → Salary on record and the owner approves it with a second confirmation. Until then the person is left out of payroll and named on the payroll page.
- Existing customer, franchise, public and `/admin` pages are unchanged. Sales works on the same leads as the existing `/admin/crm` screens; nothing was copied.

## What was built

### Database (additive only)

- [migrations/0087_team_departments.sql](../../migrations/0087_team_departments.sql): 16 new tables (salary changes, probation reviews, exits, campaigns, creatives, budget requests, spend, lead sources, payroll runs and lines, expense claims, bills, quotes, rate exceptions, account handoffs, department handoffs) and 14 new optional columns on `crm_leads`. It also switches on the "Lead follow-up reminder" rule that Phase 1 created switched off.
- Rollback: [migrations/rollback/0087_team_departments.down.sql](../../migrations/rollback/0087_team_departments.down.sql). Schema: [src/server/db/schema-dept.ts](../../src/server/db/schema-dept.ts).

### Server

| Area | File | What it does |
|---|---|---|
| Shared | [dept/core.ts](../../src/server/team/dept/core.ts) | Department membership, limits and time limits (settings), and the handoff engine: start, pick up, send back, restart, finish, late |
| HR | [dept/hr.ts](../../src/server/team/dept/hr.ts) | Employee directory by scope, probation reviews, training tasks, policy acceptance gaps, exits with handover, hiring KPIs |
| Marketing | [dept/marketing.ts](../../src/server/team/dept/marketing.ts) | Campaigns, tracking links, creative approvals, budget requests, spend capped at the approved budget, lead intake with de-duplication and "unknown" source, handoff to Sales, KPIs |
| Sales | [dept/sales.ts](../../src/server/team/dept/sales.ts) | Leads by scope, discovery fields, call queue, quotes, rate exceptions, lost reasons, handoff of won accounts, KPIs |
| Finance | [dept/finance.ts](../../src/server/team/dept/finance.ts) | Payroll inputs from HR, payroll maker → checker → owner release, payslips, expense claims, bills to pay, read-only money and margin report |
| Automation | [dept/rules.ts](../../src/server/team/dept/rules.ts) | Seven rules: probation reminder, late handoff, lead follow-up reminder, payslips after release, exit handover tasks, rate decision notice, lead source labelling and onboarding link. None approves, releases or pays |
| Buttons | [dept-actions.ts](../../src/server/team/dept-actions.ts) | One server action per button; the service checks the permission on the record |
| Permissions | [permissions.ts](../../src/lib/team/permissions.ts) | 11 new resources with defaults per role; changeable on Team → Admin → Permissions |

### Screens

| Screen | Who sees it | What is on it |
|---|---|---|
| [/team/hr/](../../src/app/team/(console)/hr/page.tsx) | HR, and managers for their own team | People, Probation, Training, Exits, Payroll inputs. KPIs: open roles, time to fill, offers accepted, joined after accepting |
| [/team/marketing/](../../src/app/team/(console)/marketing/page.tsx) | Marketing | Campaign calendar and one page per campaign (creatives, budget, spend, tracking link), Leads to hand over, Results (cost, leads, qualified, cost per lead, source with "unknown") |
| [/team/sales/](../../src/app/team/(console)/sales/page.tsx) | Sales | Leads, one page per lead (discovery, quotes, rate exception, calls, won handover, lost reason), Call queue, Rate exceptions, Results (speed to lead, quotes accepted, pipeline, customers activated) |
| [/team/finance/](../../src/app/team/(console)/finance/page.tsx) | Finance | Payroll (one page per month), Expenses, Bills to pay, Money and margin |
| [/team/expenses/](../../src/app/team/(console)/expenses/page.tsx) | Everyone | Claim an expense, see where each claim stands |
| [/team/flows/](../../src/app/team/(console)/flows/page.tsx) | Managers, HR, Finance | Open and late handoffs, approvals and stand-ins, and how each handoff works |

Every record shows "What happens next" and who is responsible. Screens work on a phone, use the existing brand styles and need no new library.

### The four handoffs between departments

| Handoff | Starts when | Who has it | Time limit | What is passed on | If it is wrong | Record |
|---|---|---|---|---|---|---|
| Marketing → Sales lead | Marketing hands over a qualified lead | The named salesperson | First call in 2 hours | Lead, source, campaign, Marketing's note | Sales sends it back with a reason; Marketing fixes it and hands over again | Audit log + events |
| Sales → Finance rate exception | Sales asks for a margin below standard | Finance Manager; the owner below the floor | Decision in 24 hours | Client, standard and requested margin, expected volume, reason | "Changes asked" → Sales sends a new version, which needs a fresh approval | Audit log + approval history |
| HR → Finance payroll inputs | HR confirms a finished month's attendance | Finance | Payroll prepared in 48 hours | Per person: working, present, leave and payable days. No salary figures | Finance sends it back; HR corrects and confirms again | Audit log + events |
| Admin → manager approvals and delegation | Any request needing a decision, or a manager going away | The named approver or their stand-in | 48 hours, then escalation (Phase 1 rule) | The request, its version and history | Reassign or set a stand-in; an edited record needs a fresh approval | Audit log |

A late handoff is told to its owner and the receiving manager once.

## How to run it

From the `vs-portal-phase-4` folder: apply migrations to the local throwaway database, run `scripts/seed.mts` and `scripts/team-demo.ts` (both refuse to run against a real database), then start the local preview on port 3100 (`.claude/team-preview.cjs`). Sign in at `/admin/login/`, then open `/team/`.

## Demo logins

Synthetic people only. Passwords are generated locally into `.data/team-demo-credentials.txt` and are never committed or printed.

| Role | Login | Try this |
|---|---|---|
| Super Admin | `admin@example.test` | Approvals: release payroll, the Marketing manager's creative |
| Super Admin (second) | `admin.two@example.test` | A second owner, for "three different people" |
| HR Manager | `hr.manager@example.test` | HR → Payroll inputs, Exits, Probation |
| Department Manager, Sales | `sales.manager@example.test` | Sales (whole team), approve Jai's expense |
| Department Manager, Marketing | `marketing.manager@example.test` | Marketing: campaign, leads to hand over |
| Finance Manager | `finance.manager@example.test` | Approvals: budget, bill, rate exception; check payroll |
| Finance Staff | `finance.staff@example.test` | Finance → Payroll: prepare and send for checking |
| Department Staff, Sales | `sales.staff@example.test` | Sales: own lead, quote, rate exception; My expenses |

## Checks, as actually run

All run on 09 Dec 2026 on this computer, against the local throwaway database only.

| Check | Result |
|---|---|
| Typecheck (`tsc --noEmit`) | Passed, no errors |
| Phase 4 tests (`src/server/team/dept/flow.test.ts`) | 20 of 20 passed. They cover: department isolation, each of the four handoffs with its send-back path and late escalation, payroll with three different people and the owner's second confirmation, salary on record, expenses and bills paid only after approval, and the 0087 rollback |
| All team and portal tests (Phases 0 to 4) | 87 of 87 passed (8 files) |
| Whole repository test suite | 1,089 passed, 4 failed, 8 skipped (1,101 tests, 153 files). The 4 failures are time-outs in older tests that have nothing to do with the portal (database backup, Shipmozo booking, WhatsApp bill, mobile app), when everything runs together on this computer. Run alone, those four files pass: 54 of 54. Which tests time out changes from run to run |
| Lint | Not run: the repository has no lint script (same as earlier phases) |

**Browser check by hand** (local preview, synthetic people only, practice mode):

- Sales staff: saw the lead handed over by Marketing with its call-by time, opened it, accepted it, and saw the quote and the rate exception waiting for Finance. Opening Finance and Marketing gave the "You do not have access" page.
- My expenses: the claim form and a claim waiting for the manager.
- Phone width (375 px): the Sales results page fits with no sideways scrolling.
- Finance staff prepared November payroll; Finance Manager checked it (and could not approve her own request); the owner was asked for the second confirmation, then released it; payslips appeared. No money moved.
- Owner: Approvals showed all the new kinds (payroll release, bill, expense, rate exception, budget, creative); HR → Salary on record, Handoffs and Marketing pages opened correctly. No browser console errors.

**Problems the browser check found, all fixed in this phase:**

1. Approving a Phase 4 request from the Approvals screen would not have run its follow-up step (the code that handles it was not loaded there). Fixed, and the payroll release above proves it.
2. The payroll total was stored in plain form inside the approval request. Removed; it is now shown only to people with salary access.
3. Payroll had nothing to prepare, because existing staff had no salary on record and there was no way to enter one. Added "Salary on record" (HR proposes, owner approves).
4. A below-standard quote showed a "Mark as sent" button that the server would refuse. The button is now hidden until the exception is approved.

## Known gaps (honest list)

- **Statutory payroll is not calculated**: no PF, ESI, professional tax, TDS, bonus or gratuity. Payslips say so. Your accountant's figures are still needed before a payslip is given as a formal salary statement.
- **Carrier invoice reconciliation, COD reconciliation and client billing were not rebuilt.** They stay in the Admin console, where they already work on real money. Finance gets a read-only summary and margin report in the team portal. Moving those screens into the team portal with Finance permissions is a separate piece of work.
- **Receivables** are shown as client wallets below zero. There is no separate invoice-ageing ledger for post-paid clients, because clients are prepaid today.
- The margin report is booked price less courier cost, before weight corrections and GST. The existing Admin P&L remains the accurate profit figure.
- **Quotes are text with a margin**, not a calculated rate card or PDF. The existing rate-list PDF and calculator are unchanged and remain the source of actual prices.
- **An approved rate exception is applied by hand** in Admin pricing. Nothing links the two automatically, on purpose.
- Lead intake from Google Ads, website forms with tracking links, and email is not connected. Only the existing Meta lead-form connection brings leads in by itself; others are added by hand. The public sign-up form does not yet read the tracking link.
- Cost per lead uses spend typed in by Marketing. The Meta ads spend already fetched for the Admin P&L is not yet joined to campaigns.
- **Existing staff have no salary on record yet.** Before the first real payroll, HR must enter each person's yearly salary and you must approve each one. Anyone missed is left out (and listed by name), never paid a guessed amount.
- A person with a salary but no attendance recorded for the month gets ₹0 for that month until HR corrects the attendance. The payroll page shows the days for each person so this is visible before release.
- Training is an ordinary task marked as training; there is no course content or quiz.
- Completing an exit closes the person's portal roles but does not disable their staff login or their old `/admin` role. Do that in Admin → Staff on the same day.
- The standard margin (25%) and floor (15%) used for rate exceptions are my assumptions. Please confirm or correct them.
- No end-to-end browser test runs automatically; the browser check was done by hand (below).

## Production configuration needed (nothing was changed in production)

- Apply migration 0087 (additive). This happens by itself if this branch is ever merged to `main`, so **do not merge without deciding to**.
- No new secret, provider or environment variable is needed. Nothing new is sent to anyone outside the company.
- Limits live in the setting `team_departments` (budget, expense and bill limits, standard margin and floor, time limits). Defaults are used until it is set.
- Give the salary grant only to the people who prepare and check payroll (Team → Admin → People).
- Make sure each department has a manager, and that Finance has at least two people, otherwise payroll cannot be checked by a second person.

## Rollback

1. Code: do not merge `portal/phase-4`, or revert the merge. The team portal stays hidden behind its existing switch either way.
2. Database: run `migrations/rollback/0087_team_departments.down.sql`. It drops only the 16 new tables and 14 new columns and removes the Phase 4 permissions, rules and settings. Existing leads keep all their earlier data. It was tested (see checks).
3. Data lost by a rollback: anything entered in the new workspaces (campaigns, quotes, payroll runs, expenses, bills). Payslip files stay in private storage.

## Decisions taken for you

Listed as P4-1 to P4-28 in [ASSUMPTIONS.md](ASSUMPTIONS.md). The ones worth a look: P4-8 (margin numbers), P4-5 to P4-7 (money limits), P4-11 (how monthly pay is worked out), P4-16 (reconciliation stays in Admin), P4-22 (what completing an exit does).
