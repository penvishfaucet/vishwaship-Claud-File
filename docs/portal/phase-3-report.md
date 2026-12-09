# Phase 3 report: Easy daily work for clients

Date: 09 Dec 2026. Branch: `portal/phase-3` (local; built on Phase 2 plus the current live code). Status: built, checked, committed, and pushed as its own branch (not `main`) on 09 Dec 2026 with the owner's go-ahead. **Not merged, not deployed. Stopped here for your review. Phase 4 has not been started.**

## Summary

- First, how each of the eight items works today was written down: [phase-3-today.md](phase-3-today.md). The client portal already did most of the brief, so Phase 3 fills the gaps and rebuilds nothing.
- New for clients: a **Today** strip on the home page with one-tap actions, a **Get started** checklist linked to the Sales handoff, a **recommended courier** by the client's own rule, **Fix this row** in bulk upload, a **low-wallet alert**, **reminders before an NDR time limit**, **photo upload** for weight disputes, **help tips** on six screens, and a **team and reply-by time** on every support ticket.
- No price, margin, wallet debit, COD payout or booking rule was changed. Nothing is charged automatically. No new message goes to any buyer; new reminders go only to the client's own in-portal Alerts.
- New client-visible screens are behind one switch (`client_daily_work`), **off in production until you turn it on**.
- Existing client behaviour and API contracts are unchanged: `/api/v1` and `/api/mobile/v1` were not edited; `/api/portal` only gained optional fields.

## What was built

### Database (additive only)

[0086_client_daily_work.sql](../../migrations/0086_client_daily_work.sql): five new empty-by-default columns on `tickets` (`team`, `priority`, `sla_due_at`, `first_response_at`, `assigned_to`) and two new tables, `client_checklists` (Sales handoff note, hidden/completed marks) and `client_reminders` (so a reminder is never sent twice). Schema: [schema-client.ts](../../src/server/db/schema-client.ts).

### Server

| Area | File | What it does |
| --- | --- | --- |
| Rules (no database) | [client-daily.ts](../../src/lib/client-daily.ts) | Recommended-courier rule, ticket routing table, checklist steps, settings shape |
| Daily work | [daily.ts](../../src/server/portal/daily.ts) | Today's numbers, delivery rate per courier, checklist, Sales handoff note (audited), reminders, the on/off switch |
| Settings | [org-settings.ts](../../src/lib/org-settings.ts) | New validated key `daily_work`, saved through the existing settings API |
| Quotes | [quote/route.ts](../../src/app/api/portal/quote/route.ts) | One extra field `recommended` in the answer; offers and prices untouched |
| Tickets | [tickets.ts](../../src/server/support/tickets.ts) | Team, priority and reply-by time on creation; first reply by a person recorded once |
| Bulk | [bulk/route.ts](../../src/app/api/portal/orders/bulk/route.ts) | Accepts rows corrected on screen; same checks as a file |
| Disputes | [disputes/[id]/route.ts](../../src/app/api/portal/disputes/[id]/route.ts), [evidence/route.ts](../../src/app/api/portal/disputes/[id]/evidence/route.ts) | Photo/PDF upload to private storage; only that client and permitted staff can open it |
| Jobs | [handlers.ts](../../src/server/jobs/handlers.ts) | `client.reminders` every 30 minutes |

### Screens

| Screen | File |
| --- | --- |
| Home: Today strip, Get started card, help tip | [portal/page.tsx](../../src/app/portal/page.tsx), [TodayStrip.tsx](../../src/components/portal/daily/TodayStrip.tsx), [FirstRunChecklist.tsx](../../src/components/portal/daily/FirstRunChecklist.tsx) |
| Daily work settings (`/portal/settings/daily-work/`) | [page.tsx](../../src/app/portal/settings/daily-work/page.tsx), [DailyWorkForm.tsx](../../src/components/portal/daily/DailyWorkForm.tsx) |
| Create shipment: "Recommended" mark | [CreateShipment.tsx](../../src/components/portal/CreateShipment.tsx) |
| Bulk upload: "Fix this row" | [BulkUpload.tsx](../../src/components/portal/BulkUpload.tsx) |
| Weight dispute: photo upload | [DisputeForm.tsx](../../src/components/portal/DisputeForm.tsx) |
| Ticket: "Handled by", "We will reply by" | [support/[id]/page.tsx](../../src/app/portal/support/[id]/page.tsx) |
| Help tips (home, create, bulk, NDR, billing, support) | [HelpTip.tsx](../../src/components/portal/daily/HelpTip.tsx), text in [client-help.ts](../../src/lib/client-help.ts) |
| Staff: Sales handoff note and client's first steps (customer → KYC tab) | [HandoffCard.tsx](../../src/components/admin/HandoffCard.tsx) |
| Staff: team, priority, reply-by / LATE in the ticket list | [admin/tickets/page.tsx](../../src/app/admin/(console)/tickets/page.tsx) |

## How to run it

Same as Phase 2, from the `vs-portal-phase-3` folder: apply migrations to the local throwaway database, run `scripts/seed.mts` for a demo client, then start the local preview on port 3100 (`.claude/team-preview.cjs`). The switch is on by itself on a local machine.

## Demo logins

- Client: `customer-a@demo.vishwaship.test` (Asha Traders, synthetic). Passwords are generated locally into `.data/demo-credentials.txt` and are never committed or printed.
- Staff logins for the admin side are in the same file. Team-portal logins are unchanged from Phase 2.

## Checks, as actually run

| Check | Result |
| --- | --- |
| Typecheck (`tsc --noEmit`) | Pass, no output |
| New tests: [daily.test.ts](../../src/server/portal/daily.test.ts) | 15 of 15 pass (recommendation, today's numbers, low-wallet and reminders once only and never touching money, checklist and handoff, ticket routing and first reply, unchanged offer fields) |
| New test: [migration-0086.test.ts](../../src/server/portal/migration-0086.test.ts) | 1 of 1 pass (migration applies; rollback removes exactly what it added) |
| Full suite | 152 test files: 151 pass, 1 fails. 1,071 tests pass, 8 not run. The one failing file is `src/server/mobile/mobile.test.ts` (not touched by Phase 3): its database set-up step ran out of its 10-second limit while the whole suite was running ("Hook timed out in 10000ms"), in both full runs. Run on its own it passes 8 of 8, both times. So: no failing assertion, but the full run does not finish green on this machine |
| Browser, as the demo client (desktop and phone width) | Home shows the checklist (3 of 4) and Today tiles with real counts; settings save, and a wrong value is refused (422); low-wallet tile turns to "Below your alert level"; NDR and bulk help tips show; bulk: a row with a bad mobile number was corrected through the new path and became valid; new ticket shows "Handled by" and "We will reply by" |

### Found and fixed during the browser check

- The automatic "we received your ticket" note was being counted as our first reply, which would have hidden the reply-by time. Now only a reply by a person counts. A test was added.

## Known gaps (honest list)

- **Not checked in the browser:** the two staff screens (handoff card, admin ticket list), the "Recommended" mark on the create-shipment screen, the "Fix this row" buttons themselves (the server path behind them was checked), and the dispute photo upload. They typecheck; the logic behind recommendation and routing is tested.
- No automated test calls the bulk or dispute-evidence routes directly.
- Reply-by hours are clock hours, not working hours, and nothing escalates a late ticket yet; staff only see "LATE". Escalation belongs with Phase 4/5 automation.
- `assigned_to` on tickets is stored but there is no screen to assign a person yet.
- "Best delivery rate" needs 20 finished parcels per courier; new clients fall back to cheapest (and are told so).
- Low-wallet and NDR reminders are in-portal only (no WhatsApp/SMS/email).
- Daily work settings has no menu entry; it is opened from the Today strip.
- The recommended mark is on the main create-shipment screen only, not on "book an existing order".

## Production configuration needed (nothing was changed in production)

1. Owner approval to merge. Merging to `main` deploys the live site and runs migrations 0083–0086.
2. To show the new client screens: set `pricing_settings` key `client_daily_work` to `{"on":true}`. Until then clients see no difference except the optional "Fix this row" and photo upload.
3. Private storage (Backblaze B2, already configured) is used for dispute photos; no new keys.
4. No new provider, secret or environment variable.

## Rollback

- Code: do not merge, or revert the Phase 3 commit.
- Database: [0086_client_daily_work.down.sql](../../migrations/rollback/0086_client_daily_work.down.sql) drops the two tables, the five ticket columns and the two settings keys. Tested. Uploaded dispute photos would remain in storage under `dispute-evidence/`.

## Decisions taken for you

Logged as P3-1 to P3-15 in [ASSUMPTIONS.md](ASSUMPTIONS.md). The one you may want to change: **reply-by hours per ticket type (P3-7)**.
