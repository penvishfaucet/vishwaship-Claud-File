# Vishwaship CRM app and Sales Control Centre 360°

Released 2026-12-15. URL: **https://www.vishwaship.in/crm/** (the app; vishwaship.in/crm/ works too, with its own sign-in). Android app: **in.vishwaship.crm** (`/downloads/vishwaship-crm.apk`).

**Interface (owner, 2026-12-15): the app IS the website's Sales360.** `/crm/` only signs the person in and opens `/admin/sales360/`; there is no separate app interface.
- Leads, lead page, My tasks, WhatsApp, pipeline etc. are the existing Sales360 pages.
- The newer screens are two Sales360 tabs under `/admin/sales360/crm/…`: **Live team & control** (live team, delays, bulk assign, instructions, attendance, activity, team reports; managers) and **Follow-ups & promises** (follow-ups, meetings, promises, daily report, leaderboard, my performance, notifications, app settings).
- Added to existing pages: Overview (needs attention, work numbers), My tasks (Start My Work), lead page (promises, meetings & demo, instructions, Verified / Staff reported, voice note, call details), header (my status, CRM bell).
- Old `/crm/…` links still work: `src/lib/crm-paths.ts` maps each one to its Sales360 screen.
- Opening animation: Android plays it natively (`CrmLauncherActivity`, `WaveLogoView`); an iPhone / browser install plays `WaveSplash` at `/crm/?source=app`.

## What it is

A mobile-first app for the sales team, built on the existing Sales360 CRM: the same backend, database, leads, contact plan (5 messages / 5 calls), AI salesman, commission and expense data. It does not replace `/admin/sales360/`; both work on the same records.

| Who | What they see | Bottom navigation |
| --- | --- | --- |
| Owner (Super Admin), Sales Admin and Sales Manager (Sales360 role `owner` or `manager`) | Sales Control Centre 360° | Home · Team · Leads · Reports · More |
| Sales Executive (Sales360 role `executive`) | Own leads and work | Home · Leads · WhatsApp · Follow-ups · More |

The role comes from the existing Sales360 roles (`s360Role`). Nothing new to set up: a staff member with Sales360 access can sign in.

## Audit: what already existed and was reused

- **Leads, stages and quality:** Sales360 core (`src/server/sales360/core.ts`), including `leadFor`, `logCall`, `markWhatsAppOpened`, `setFollowUp`, `setStage`, `assignLead`, the cadence plan and the AI drafts.
- **Activity history:** the `crm_activities` and `crm_events` tables.
- **WhatsApp inbox:** the Cloud API and `sendFromInbox`.
- **Commission and payouts:** `RepMoney` and `repLines`. These are only **read**; the rules are unchanged.
- **Push and auth:** web push (VAPID) with `push_subscriptions`, staff sessions, and the rate limit and audit log.

## Added

- **Migration `0112_crm_app`:**
  - Staff presence (status and heartbeat).
  - Status log.
  - CRM notifications.
  - Admin remarks and instructions.
  - Customer commitments.
  - Bulk-assignment jobs.
  - Source / verification on activities.
  - Lead fields for demo, meetings, journey and first-response time.
- **Server modules in `src/server/crm-app/`:**
  - presence
  - control centre stats
  - accountability (SLA and escalation levels 1–4)
  - notifications
  - bulk jobs (10,000+ leads in batches, resumable, retry of failed rows)
  - employee 360°
  - lead workspace
  - 21 reports
  - daily report
- **API:**
  - `/api/crm/` (GET views, POST ops)
  - `/api/crm/push/`
  - `/api/crm/export/` (CSV, Excel, print-to-PDF)
- **UI:**
  - `/crm/…` (opens the matching Sales360 screen), `/admin/sales360/crm/…` (the newer screens)
  - `/crm/login/`, `/crm/forgot/`
  - manifest and icons
- **Background jobs** (`src/server/jobs/handlers.ts`):
  - notification sweep every 2 minutes
  - bulk jobs every minute
  - daily report at the configured hour
- **Android app** (`android/crm`): a Trusted Web Activity, with one notification channel and sound per category.

## Honesty rules (spec sections on monitoring and fake data)

- **Calls:** a call counts only after its post-call report is saved. Opening the dialer is logged as "dialer opened", not as a call. Calls are labelled **Staff reported** because no telephony provider is connected.
- **WhatsApp from the CRM:** messages sent through Vishwaship WhatsApp (Cloud API) are **Verified**.
- **WhatsApp from a personal number:** these count only when the salesperson marks them sent, and are labelled **Staff reported**.
- **Presence:** "active" means the CRM is open and was used in the last 2 minutes. Statuses the salesperson chooses (break, meeting, field visit) are shown as **self-reported**.
- **Never recorded:** the app never uses the microphone (except speech-to-text that the user starts on a note), camera, location, screen, contacts, call log or personal chats. Every user sees this disclosure once.
- **Commission:** no commission percentage, eligibility or calculation was changed. The app only displays existing data.

See also: [API.md](API.md), [DEPLOYMENT.md](DEPLOYMENT.md), [TESTING.md](TESTING.md), [THIRD-PARTY.md](THIRD-PARTY.md).

## Transfer leads (owner / sales manager)

- **List:** Lead Workspace → *Select all leads to transfer* → *Select all N in this list* (every page of the current step and filters) → pick the salesman → *Transfer N*.
- **Whole person:** *⇄ Transfer leads* (Lead Workspace, Sales team) → From, steps (all or some, also Converted and Closed), To. Staff who left stay in "From" while they own leads.
- **One lead:** *⇄ Transfer* on the card, or the Owner box on the lead page.
- Step, notes, calls, chats and follow-ups stay on the lead; open promises and the old owner's planned meetings move to the new owner (`moveOpenWork`). History: `crm_lead_assignments` and the timeline.
- The customer's commission salesman (`orgs.sales_user_id`) is not changed. Converted counts in targets and reports follow the lead owner.
- Server: `bulk.ts` (`transferOptions`, `filter.stages`); tests: `src/server/crm-app/transfer.test.ts`. Executives get 403.

## Call lists and Call tracker

- Every open lead is in exactly one list: *Not called yet → 1st → 2nd → 3rd → 4th → 5+ calls done*, or *Not answered* / *Call back later* when that was the result of the last call. Worked out from `call_attempts` and `last_call_outcome`, so there is nothing to move by hand and no migration. Rule: `src/lib/sales360-calls.ts`; SQL twin: `src/server/sales360/calls.ts`.
- **Lead Workspace:** the *Calls* chips work in every open step and in *All open*, together with the other filters, bulk transfer and export. *Not called yet* adds waiting-time chips; the longest waiting lead comes first.
- **Call tracker** (`/admin/sales360/calls/`): totals, salesman-wise table (managers), leads waiting longest.
- *Call back later* needs a time and moves a New / Potential lead to Follow-up. Other results never move the step (except Invalid number).
- Only a saved call result counts as a call; tapping Call does not.

## Customer profile (pricing, wallet, KYC) inside Sales360

- Opens from the *Customer profile* button on a lead card or lead page, and from Retention. The button shows only when the lead has a Vishwaship account and the person may open it. Page: `/admin/sales360/customer/[orgId]/`.
- **Pricing:** activate a price list, own margin per courier, rate PDF. **Wallet:** credit / debit with a reason and a confirmation, latest passbook. **KYC:** documents, approve / ask changes / reject, upload.
- **Authority:** the owner has everything. Others get it per person on *Sales team & assignment → Customer profile authority* (owner only, all off at the start). Stored in `pricing_settings.sales360_customer_access`, every change audited. A staff role that already has the permission in Admin keeps it here.
- A salesman with authority: only customers whose lead is assigned to him now (a sales manager: all customers); credit up to the daily limit (₹1,000 unless changed); no margin or rate plan below the minimum margin set in Quotations (`floorBps`), or the default if that is lower; no KYC approval without documents. Every wallet entry that is not the owner's goes to the staff bell.
- Server: `access.ts` (rights), `customer.ts` (actions, reusing the price-list, margin, ledger and KYC functions of Admin), `src/server/kyc-review.ts` (shared with Admin → KYC). Tests: `customer.test.ts`.
