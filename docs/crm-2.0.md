# Vishwaship CRM 2.0 (inside Sales360)

Built 2026-12-16 on the existing Sales360. Nothing was removed or rebuilt; every change goes through `src/server/sales360/core.ts`.

## Gap analysis

| Area | Existing (kept) | Added |
|---|---|---|
| Lead sources, dedupe | Meta, website, WhatsApp, manual, sign-up; match by mobile / e-mail | Excel / CSV import, repeat enquiries go into the old history and reopen a closed lead |
| Assignment | Manual, bulk, equal split, counts, transfer, optional auto | List of leads owned by people whose login is off |
| Daily work | Task list | Start Work: saved queue, progress, Save & Next, skip with reason, pause / resume |
| First contact | 5 messages + 5 calls plan | Introduction first (opened / confirmed / verified / exception), call, outcome |
| Outcomes | 5 outcomes | 20 outcomes mapped to the same 5, so old reports keep counting |
| Re-attempt | Fixed retry times | Rules per outcome inside working hours, manager review after the last try |
| Follow-ups | Today / overdue / upcoming | Tomorrow tab, reason needed to move one, last discussion on the card |
| Lifecycle | 7 sales steps | 14 steps read from the real account, KYC, recharge and shipments |
| Control | Live team, reports | Attention list, team cards, funnel by person / team / source / campaign / business |
| Phone | Desktop module bar | Bottom navigation, cards, bottom sheets, fixed Save bar |

## How the status stays right

`crm_leads.life` is always recomputed from records (`deriveLife` in `src/lib/crm2.ts`, `src/server/crm2/sync.ts`): at once when Sales360 opens, and by a job every 5 minutes. Late, repeated or out-of-order events give the same result. Only a credited, non-demo recharge converts a lead. A manual step is possible only while the lead has no account.

## Database, backup and rollback

Migration `0115_crm2_flow.sql` only adds columns, tables and indexes. It drops and rewrites nothing that existed.

1. Backup: Neon keeps point-in-time history. Note the time before the deploy; a branch can be restored from that time.
2. Code rollback: revert the merge and push. The old code ignores the new columns.
3. Database rollback (normally not needed): `migrations/rollback/0115_crm2_flow.down.sql`. It deletes only CRM 2.0 data (sessions, next-action fields, qualification details).

## Known limits

- Phone calls are reported by staff. Call length and recordings do not exist, so they are not shown.
- WhatsApp from a salesperson's own phone can only be confirmed by that person. "Verified" is used only for the business API.
- Teams are names for reports; there is no automatic assignment by team or region.
- Portal events reach the CRM within about 5 minutes when nobody has Sales360 open.
