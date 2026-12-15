# Testing report (2026-12-15)

## Automated

- **Typecheck:** `tsc --noEmit -p tsconfig.build.json` passes.
- **Unit tests:**
  - `src/lib/crm-app.test.ts`: 12 tests covering presence state, business hours, delay buckets, quick follow-up times, score totals, call results, input cleaning and period ranges.
  - `src/lib/sales360-cadence.test.ts`: 6 tests.

## Manual (local server, fresh test database, mobile viewport 375×812)

### Sales Executive (test user)

| Check | Result |
| --- | --- |
| Sign in with mobile number + Remember me | OK, 30-day session |
| One-time disclosure screen | OK |
| Home: tasks waiting (25) and work buckets | OK |
| Start My Work opens the next lead | OK |
| Call report saved: stage → Interested, Call 1/5, follow-up tomorrow, labelled Staff reported | OK |
| Skip / Next move to the next lead | OK |
| Message 2 before message 1 | Refused |
| Vishwaship WhatsApp outside the 24-hour window | Not exercised (message 2 was refused first because message 1 was not sent) |
| Connected call without a summary | Refused |
| Not-answered call counted as Call 1/5 | OK |
| Admin views (team, attention, bulk, other people's profiles, manager reports, sessions) | 403 for executives |

### Owner

| Check | Result |
| --- | --- |
| Control Centre: counters match the executive's work (2 calls, 1 connected, 1 WhatsApp) | OK |
| Needs Your Attention: unassigned (15), untouched after assignment | OK |
| Bulk assignment: select all 15 matching, exclude 1 → 14; by-workload preview gives all 14 to the person with no open leads; job ran (14 changed) | OK |
| All GET views (team, negligence, follow-ups, Employee 360° tabs, timeline, daily, leaderboard, bell, settings, sessions, meetings, funnel, inbox, bulk jobs) | 200 |
| All 21 reports for "this month" | 200 |
| CSV, Excel and PDF (print) exports, and the daily report CSV | 200 |

### Android

| Check | Result |
| --- | --- |
| Release APK built | Yes |
| Signed with the upload key (SHA-256 matches assetlinks) | Yes |
| Permissions | Only INTERNET and POST_NOTIFICATIONS |

## Not tested here

- Real push delivery to a phone, and the Android notification channel sounds (they need a phone with the app installed).
- Sending through Vishwaship WhatsApp in the local test, which has no Meta credentials.
