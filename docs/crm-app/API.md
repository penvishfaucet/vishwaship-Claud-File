# CRM app API

All endpoints require a staff session (cookie `vs_ss`) with a Sales360 role. Writes require a same-origin request and are rate limited (600 requests per 5 minutes per user). Executives see and change only their own leads; manager-only views return 403.

## GET /api/crm/?v=<view>

| View | Who | Returns |
| --- | --- | --- |
| `me` | all | user, role, status, disclosure accepted |
| `control` (`period`) | all (own numbers for executives) | team / lead / work counters |
| `team` | manager | live sales team with presence |
| `attention` | manager | "Needs your attention" items |
| `negligence` | manager | delay buckets with SLA and escalation level |
| `followups` (`tab`) | all | today / overdue / upcoming / done |
| `commitments`, `remarks`, `meetings` | all | lists |
| `leads` (`view`, `q`, filters, `page`) | all | 40 per page |
| `lead` (`id`) | owner of the lead / manager | lead workspace |
| `work` (`skip`) | all | next lead for Start My Work |
| `profile` (`id`, `tab`) | manager, or self | Employee 360° tab |
| `timeline` | manager | immutable activity timeline with source |
| `report` (`key`, `period`, `from`, `to`, `user`) | per report | table / chart |
| `reports` | all | list of reports allowed |
| `daily` (`day`) | all | daily report |
| `leaderboard`, `funnel`, `bell`, `inbox`, `chat`, `templates`, `people`, `settings`, `targets` | all or manager | as named |
| `bulk_jobs`, `bulk_job` | manager | bulk assignment jobs |
| `sessions` | owner | sales team sign-ins |

## POST /api/crm/ — `{ op, ... }`

The ops, grouped:

- **Presence:** `heartbeat`, `status`, `accept_disclosure`.
- **Calls and messages:** `dial`, `call_report`, `msg_step`, `wa_text`, `wa_template`, `ai_suggest`.
- **Lead changes:** `note`, `followup`, `stage`, `quality`, `demo`, `meeting`, `meeting_close`, `commitment`, `commitment_close`.
- **Remarks:** `remark`, `remark_answer`, `remark_close`.
- **Assignment (managers):** `assign`, `bulk_preview`, `bulk_start`, `bulk_step`, `bulk_retry`.
- **Other:** `read`, `daily_note`.
- **Admin only:** `settings`, `targets`.
- **Owner only:** `revoke_sessions`, `suspend` (never the owner's own login or another owner).

Validation is done with zod. Errors return `{ error: { code, message } }`.

## Other endpoints

- **`/api/crm/push/`:** GET returns the VAPID public key. POST subscribes and DELETE unsubscribes; subscriptions are stored as kind `staff`.
- **`/api/crm/export/?key=<report>&format=csv|xlsx|pdf`:**
  - Every export is written to the audit log.
  - Limited to 60 exports per hour.
  - CSV values are guarded against spreadsheet formula injection.
  - `pdf` is a print page; use the browser's "Save as PDF".

## Push tags

Every CRM push has the tag `crm:<category>:<id>`. The categories are `new_lead`, `assigned`, `whatsapp`, `followup`, `overdue`, `meeting`, `recharge`, `conversion`, `instruction` and `escalation`.

- **In the open app:** the service worker forwards the push, and the app plays a short tone for the category.
- **Android app:** each category is shown on its own channel with its own sound.
