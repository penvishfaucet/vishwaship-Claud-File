# Phase 5 report: Owner dashboard, hardening and launch readiness

Date: 10 Dec 2026. Branch: `portal/phase-5` (built on `portal/phase-4`). Status: built, checked and committed locally. **Not pushed, not merged, not deployed.** This is the last phase. Stopped here for your review.

## Summary

- **Owner dashboard**: one page with everything waiting for a decision, the sales pipeline, payments and COD, campaign spend, hiring, attendance today, and whether handoffs, automation and backups are healthy. Each box opens the screen where the work is done.
- **Data and downloads** page: backups, removal of old candidate data, download limits and a download log.
- **Security review** done; six things were fixed (the important one: confirmation codes can never be shown on screen on the live site).
- **Launch documents**: launch checklist, runbook, admin guide and short role guides.
- The Vishwaship logo is now in the top bar of the team portal and the careers pages.
- Nothing is sent, paid or deleted by itself. Existing customer, franchise, public and `/admin` pages are unchanged.

## What was built

| Area | File | What it does |
|---|---|---|
| Database | [0088_team_owner.sql](../../migrations/0088_team_owner.sql), [rollback](../../migrations/rollback/0088_team_owner.down.sql), [schema-owner.ts](../../src/server/db/schema-owner.ts) | Two new tables (download log, removal record), one new column (`candidates.removed_at`), five indexes. Additive only |
| Dashboard | [owner/dashboard.ts](../../src/server/team/owner/dashboard.ts), [owner/page.tsx](../../src/app/team/(console)/owner/page.tsx) | Reuses the figures of each workspace; every part and row respects the person's access |
| Downloads | [owner/exports.ts](../../src/server/team/owner/exports.ts), [api/team/export](../../src/app/api/team/export/route.ts), [reports/page.tsx](../../src/app/team/(console)/reports/page.tsx) | One place for all downloads: scope, daily limit, row limit, log, audit |
| Backups, keeping period, practice/live switch | [owner/retention.ts](../../src/server/team/owner/retention.ts), [admin/data/page.tsx](../../src/app/team/(console)/admin/data/page.tsx), [owner-actions.ts](../../src/server/team/owner-actions.ts) | Backup status and "make one now"; removal of expired candidate data; live/practice switch on the Automation page |
| Security | [settings.ts](../../src/server/team/settings.ts) (`codeOnScreen`), file-open checks in [finance.ts](../../src/server/team/dept/finance.ts) and [marketing.ts](../../src/server/team/dept/marketing.ts) | See [security-review.md](security-review.md) |
| Permissions and menu | [permissions.ts](../../src/lib/team/permissions.ts), [TeamShell.tsx](../../src/components/team/TeamShell.tsx) | New areas "Owner dashboard" and "Data and downloads", Super Admin only by default |
| Logo | [TeamShell.tsx](../../src/components/team/TeamShell.tsx), [PublicShell.tsx](../../src/components/team/PublicShell.tsx), [team.css](../../src/styles/team.css) | Existing Vishwaship logo (white-on-navy version) with "Team" / "Careers" beside it |
| Tests | [owner/flow.test.ts](../../src/server/team/owner/flow.test.ts), [owner/security.test.ts](../../src/server/team/owner/security.test.ts) | 18 tests |
| Documents | [launch-checklist.md](launch-checklist.md), [runbook.md](runbook.md), [admin-guide.md](admin-guide.md), [role-guides.md](role-guides.md), [security-review.md](security-review.md) | |

## How to run it locally

See [runbook.md](runbook.md), section 7. Open `http://localhost:3100/admin/login/`, then `/team/owner/`.

## Demo logins

All synthetic (`@example.test`). One login per role; the list and the passwords are written to `.data/team-demo-credentials.txt` when the demo script runs. That file is never committed. The Super Admin login is `admin@example.test`.

## Checks, as actually run

| Check | Result |
|---|---|
| Typecheck (`tsc --noEmit`) | Passed, no errors |
| Phase 5 tests (`src/server/team/owner`) | 18 of 18 passed |
| All team and portal tests (`src/server/team src/server/portal src/lib/team`) | 104 of 104 passed (run before the live/practice switch test was added; that test passes in the Phase 5 run above) |
| Full suite, one run | 1,085 passed, **7 failed**, 27 skipped, in 7 older files: GST route, backup, Shipmozo booking, CRM leads, mobile, plans, avatar. None is portal code. The preview server was running at the same time |
| Those 7 files run again on their own | All passed (5 files together: 47 passed; `mobile` 8 of 8 and `plans` 19 of 19 alone, after stopping the preview server). They time out when the whole suite runs at once on this computer |
| Lint | Not run. The project has no working lint setup; this is unchanged from earlier phases |
| Browser, as Super Admin | Owner dashboard, Data and downloads, one download, bad download refused (400), candidate removal with the second step (name became "Removed candidate"), phone width 375 with no sideways scroll, logo visible |
| Browser, as a non-admin | **Not checked in the browser.** Refusal for other roles is covered by tests only |

## Assumptions

P5-1 to P5-8 in [ASSUMPTIONS.md](ASSUMPTIONS.md).

## Known gaps

| Gap | Effect | Suggested fix |
|---|---|---|
| Dashboard money figures are simple sums | Margin is before weight corrections and GST | The Admin P&L stays the accurate figure; the page says so |
| Candidate data removal is a button, not automatic | Someone must press it monthly | Automate after a lawyer approves the notice wording |
| Removed data stays in backups up to 30 days | Normal for backups | Run removal again after a restore |
| Uploaded files are not in the database backup | A lost storage bucket loses files | Turn on versioning in the storage account |
| Non-admin screens for this phase not checked in the browser | A wording or layout problem could exist | Check in your review |
| WhatsApp, e-sign, SMS and extra lead sources are still practice or not built | See launch checklist section 2 | Owner decisions |
| No outside security test, no accessibility tool run | See security review | Before real salary data |
| Full test suite is unstable when run all at once on this computer | Older tests time out, pass alone | Investigate separately |

## Production configuration required

Nothing has been done on the live site. The full list, in order, is [launch-checklist.md](launch-checklist.md). In short: backup, merge when you decide, migration 0088 applies by itself, turn on `internal_portal`, add people, then switch messages to live. No new secret is needed.

## Rollback

1. Fastest: `internal_portal` off.
2. Code: do not merge `portal/phase-5`, or revert the merge.
3. Database: [0088_team_owner.down.sql](../../migrations/rollback/0088_team_owner.down.sql) drops only what this phase added (tested). Lost: the download log and the removal record. Personal data already removed cannot come back except from a backup.
