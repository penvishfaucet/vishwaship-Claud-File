# Launch checklist — Vishwaship team portal

For the owner. Nothing in this list has been done. The portal is switched **off** on the live site until step 3.
Tick each line with the technical person. Do them in this order.

## 1. Decisions only you can take

| # | Decision | Default in the code today | Where it is changed |
|---|---|---|---|
| 1 | Standard margin and the lowest margin Finance may approve | 25% and 15% | Setting `team_departments` |
| 2 | Amounts above which you must approve | Campaign budget ₹5,000 · expense ₹10,000 · bill ₹25,000 | Setting `team_departments` |
| 3 | Leave numbers and working days | See Phase 2 report, P2-1 to P2-3 | Team → Admin → Settings |
| 4 | How long declined candidates are kept | 180 days | Team → Admin → Settings |
| 5 | Who may see salary, KYC and bank details | Nobody except you | Team → Admin → People |
| 6 | Downloads a day, rows in a file | 20 and 5,000 | Team → Admin → Data and downloads |
| 7 | Offer letter wording and the candidate privacy notice | Draft text | A lawyer should read both before the first real offer |

## 2. Everything that is a practice (mock) part today

Each of these is clearly labelled "Simulated" on screen. This is the exact work needed to make each one real.

| Part | What happens today | What is needed to go live | Who |
|---|---|---|---|
| **Email from the portal** (candidate messages, approval notices, reminders, digests) | Stored and shown as "Simulated". Nothing is sent | Set `team_delivery_mode` to `{"mode":"live"}`. It then uses the email sending the site already has. No new key | Super Admin, one click under Team → Admin → Automation |
| **Confirmation codes** (the second step, candidate sign-in) | On this computer: shown on screen as a practice code. **On the live site: always emailed, never shown**, even in practice mode | Working site email (already set up). Each staff member needs a correct work email on their account | Technical person checks one code arrives |
| **WhatsApp from the portal** | Always simulated, also in live mode | Create the portal message templates in the **real** WhatsApp Business account (not the test one), wait for Meta approval, then connect them in `src/server/team/notifications.ts` (`liveWhatsapp`) | Technical person + you for Meta |
| **E-signature on offers** | "Simulated signing" button. It has no legal weight | Choose a provider. Add its API key and webhook secret as server-side environment values. Write its adapter behind the interface in `src/server/team/hiring/esign.ts`. Point its callback to `/api/webhooks/esign/` | You choose; technical person builds |
| **SMS** | Not built | Only if you want it | — |
| **Lead intake** from Google Ads, website forms and email | Only the existing Meta lead form brings leads in by itself. The "Simulate a lead" button is for practice | Connect each source to `intakeLead` in `src/server/team/dept/marketing.ts`; make the public sign-up form read the tracking link | Technical person |
| **Paying people and bills** | The portal never pays. Finance pays from the bank and types the bank reference | Nothing to configure. This is by design | — |
| **Applying an approved rate exception** | Approval changes no price. Someone sets the client's rate in Admin pricing by hand | Nothing to configure. This is by design | Admin |
| **Statutory payroll** (PF, ESI, professional tax, TDS) | Not calculated. Payslips say so | Your accountant's figures, or a payroll provider, before a payslip is used as a formal salary statement | You + accountant |

## 3. Switching on, in order

1. **Take a backup and check it** (see the runbook, section 2). Do not continue without it.
2. **Merge the portal branch into `main` only when you decide to.** Pushing to `main` deploys the live site and runs migrations 0083 to 0088 by itself. They only add tables and columns; no existing data changes.
3. Keep these server values exactly as they are: `APP_ENCRYPTION_KEY` (salaries, backups and file links depend on it; if it changes, stored salaries cannot be read), `APP_URL`, `DATABASE_URL`, and the storage values (`S3_*`). No new secret is needed for the portal.
4. Check `/api/public/version/` shows the new build time (about 5 minutes after the push).
5. Check the background job runner is running (`/api/public/jobs-health`). Without it, reminders, escalations, daily tasks and the nightly backup do not run.
6. Turn the portal on: Admin console → Services → **Team portal switch** (`/admin/settings/team-portal/`, owner only). It sets `internal_portal` = `{"on":true}`. Until this moment nobody can open `/team/`.
7. Sign in at `/admin/login/`, open `/team/`. Under Admin → People press **Add existing staff**, then give each person their role, department and manager.
8. Make a second Super Admin, or set a stand-in. You cannot approve your own request.
9. Make sure Finance has two people (one prepares payroll, the other checks) and each department has a manager.
10. HR enters each existing person's salary under HR → Salary on record. You approve each one. Until then that person is left out of payroll.
11. Open Admin → Data and downloads. Confirm "Today's backup exists".
12. Do one full practice round in practice mode with real staff: a leave request, an expense claim, a lead handoff. Then switch `team_delivery_mode` to live.
13. Client screens from Phase 3 have their own switch: `client_daily_work` = `{"on":true}`. Turn it on separately, when you want clients to see them.

## 4. After switching on

- Week 1: open the Owner dashboard every morning. Look at "Past their due time", "Automation failures" and "Today's backup".
- Month 1: open Admin → Audit log and Admin → Data and downloads once a week. Look for downloads you do not expect.
- Every month: Admin → Data and downloads → remove candidates who are past the keeping period.
- Every 3 months: review who holds the salary, KYC and bank grants. Remove the ones no longer needed.

## 5. Switching off again

Fastest: Admin console → Services → Team portal switch → "Turn the team portal off". Every `/team/`, `/apply/` and `/candidate/` page stops at once and nothing else on the site changes. Data stays. See the runbook for the full rollback.
