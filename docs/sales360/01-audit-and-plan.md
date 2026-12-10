# Sales360 — audit, architecture, permissions, migration plan

Owner request (10 Dec 2026): replace the Admin CRM with "Sales360", the enterprise sales CRM in the owner's spec
and the UI design book `Vishwaship_Sales360_UI_Design.pdf` (20 screens). Built in phases; each phase is tested and
released before the next. This file is the plan of record.

## 1. Audit — what already exists (reuse, do not duplicate)

| Area | Where | Reuse in Sales360 |
|---|---|---|
| Leads | `crm_leads`, `crm_activities` (schema.ts), `server/crm/leads.ts` (create, dedupe by mobile, Meta ingest, timeline, sweeps) | **The lead store.** Sales360 adds columns; nothing is copied. Old `status` stays in sync. |
| Lead helpers | `lib/crm.ts` (normMobile, tel/WhatsApp links, call outcomes, IST helpers, priority) | Reused; Sales360 adds `lib/sales360.ts` for stages / quality / score. |
| Old CRM pages | `/admin/crm/` (list, `[id]`, today, messages, earnings, team live, sales team) and `POST /api/admin/crm` | Kept working ("CRM (old)"), linked from Sales360 settings. Sales360 calls the same WhatsApp send / log code. |
| Meta Lead Ads | `server/marketing/meta-leads.ts` → `ingestMetaLead` (idempotent by Meta lead ID) | Phase 2 adds signature check, full attribution ids, retry and reconciliation on top. |
| WhatsApp | `server/crm/whatsapp.ts` (Cloud API session + template sends, unread counts, delivery from webhooks), real WABA 2101374740510469 | Phase 3 inbox reuses it; no scraping, delivery shown only from provider status. |
| Round robin | `server/crm/sales.ts` `nextSalesman`, `sales_reps.auto_assign` | Reused as the round-robin mode. |
| Commission | `sales_reps`, `sales_commissions`, `sales_payouts` (profit share per delivered shipment, payouts by UPI with UTR) | Phase 5 adds recharge-based rules **capped by Vishwaship's profit** (profit protection), same payout table. |
| Team portal Sales workspace | `server/team/dept/sales.ts` (discovery, quotes, rate exceptions needing approval, lost reasons, handoff) on the same `crm_leads` | Untouched; it keeps reading `status`, which Sales360 keeps in sync. |
| Rates | rate calculator / `server/pricing`, `server/quotes` | Phase 4 quotations call the same engine; execs cannot change cost or margin. |
| Wallet / recharges / KYC | `ledger_entries` (idempotency keys), recharges, KYC approval | Conversion milestones (registered, KYC, first verified recharge) are read from these, never typed in. |
| CSV | `lib/csv.ts` (formula-injection safe) | All exports. |
| Audit | `server/audit.ts` | Every assignment, stage change, bulk action. |
| Roles | `server/auth/rbac.ts` staff roles + `crm.read` / `crm.manage` | Mapped to Sales360 roles below (server-side). |

## 2. Architecture

- **Data:** `crm_leads` gains: `lead_no` (display `#VS-1048`), `stage` (14 stages), `quality`, `score` + `score_reasons`,
  `email_norm`, `monthly_orders`, `daily_orders`, `sales_channel`, `requirement`, `lost_reason`, `stage_changed_at`,
  `first_contact_at`, `sla_due_at`, `assigned_at`. New table `crm_lead_assignments` (assignment history: from, to, by,
  mode manual / round_robin / smart, reason). Old `status` is derived from `stage` on every Sales360 write
  (`legacyStatus(stage)`) so old pages, sweeps, badges and the team portal keep working.
- **Code:** `src/lib/sales360.ts` (pure: stages, legacy mapping, quality, score with reasons, orders parsing, follow-up
  presets, email normalisation) · `src/server/sales360/` (roles, leads query, assignment, workspace actions, KPIs) ·
  `POST /api/admin/sales360` (one zod-validated op endpoint, like the old CRM) · pages under `/admin/sales360/`.
- **No new frameworks.** Same Next app router, drizzle, admin CSS, `AdminShell`.
- **Times:** stored UTC, shown IST.

### Pipeline (14 stages; stage, call outcome, quality and follow-up are separate fields)

new → assigned → attempted → contacted → qualified → requirement → quotation → negotiation → signup_sent →
registered → kyc_pending → activated → converted · lost.
"Converted" = first verified eligible recharge (design p.10); registered / KYC / activated are milestones read from
the customer, KYC and wallet modules.

Legacy status: new, assigned → new · attempted, contacted → contacted · qualified … signup_sent → interested ·
registered … converted → signed_up · lost → lost (or not_interested when the reason says so).

## 3. Permission matrix (enforced on the server, `server/sales360/roles.ts`)

| Sales360 role | Who | Leads seen | Assign / reassign | Bulk + export | Settings / rules | Commission |
|---|---|---|---|---|---|---|
| Owner | staff role `owner` | all | yes | yes | yes | all, approve payouts |
| Sales Manager | staff with `crm.manage`, or a sales rep marked manager (`sales_reps.is_manager`) | all | yes | yes | assignment / SLA (not commission rules) | team view |
| Sales Executive | staff with `crm.read` only (role `sales`, support, operations) | only own | no (can take nothing) | own leads export no | no | own only |
| Finance | staff role `finance` | no lead PII | no | commission/recharge reports | no | review / mark paid |

Executives never see other people's leads (404), never change costs/margins, never delete.

## 4. Migration & rollback

- Additive migration `0091_sales360_core.sql`: new nullable / defaulted columns + `crm_lead_assignments`; backfill
  `stage` from `status`, `quality` from `temperature`/priority, `email_norm`, `assigned_at`. No column dropped, no row
  deleted. Rollback: `migrations/rollback/0091_sales360_core.down.sql` drops only what was added.
- Navigation: the SALES menu points to Sales360; the old CRM pages stay reachable (archived link "CRM (old)") until
  the owner says to retire them. Old data is never deleted.

## 5. Phases

1. **Core** (this release): lead model + 14-stage pipeline, quality, score, dedupe (phone + email), assignment
   (manual / round robin / smart) with history, All / New / Unassigned / My leads with filters, bulk assign, CSV export,
   Kanban pipeline, one-screen workspace (call, WhatsApp, note, call outcome, follow-up quick buttons, quality, stage,
   Next Lead, keyboard shortcuts), My tasks queue, Overview KPIs from live data.
2. **Meta Lead Ads**: webhook signature check, attribution ids (campaign / adset / ad / form), retry + reconciliation,
   form field mapping screen, SLA escalation.
3. **WhatsApp inbox + templates + workflow engine** (official Cloud API only, approved templates for automation,
   quiet hours, stop on reply / convert / opt-out).
4. **Calendar, quotations (existing rate engine), convert via secure invite → signup/OTP/KYC, ownership fields.**
5. **Recharge commission rules, wallet + payout workflow, targets, leaderboard** (capped by profit).
6. **Conversions API, campaign performance, retention, reports, import, global search, notifications.**

## 6. Open decisions taken by Claude (owner delegates; profit protected)

- Recharge-based commission (spec) vs today's profit share: Phase 5 will pay % of verified recharge **but never more
  than the existing profit-share cap on that customer's actual profit** — no rule can make a sale lose money.
- Sales Manager is a flag on the sales rep (no new login role), so the team portal and staff logins are unchanged.
