# Phase 0 — Discovery

Written 08 Dec 2026 from a read-through of the repository. No feature code was changed in this phase.

## 1. Summary

- The repository is one Next.js application that already contains the public website, the client portal (`/portal`), the staff console (`/admin`), the franchise portal (`/franchise`), merchant storefronts (`/s/[slug]`), a mobile API and a public API.
- Most of what Phase 3 (client daily work) asks for already exists and will be simplified in place, not rebuilt.
- Sales already has a working CRM (leads, calls, follow-ups, round-robin, commission). Phase 4 Sales extends it.
- Hiring, employees, departments, tasks, attendance, leave, payroll, approvals and e-signature do not exist at all. Phases 1, 2 and most of 4 are new.
- The foundation pieces the prompt asks for (job queue, private encrypted storage with expiring links, email with retry and logs, WhatsApp, webhook dedupe, audit log) exist in a basic form. Phase 1 extends them; it does not add a second system.
- Three things need your decision before Phase 1 (see `ASSUMPTIONS.md`, Questions): MFA, how portal code reaches production, and money/legal defaults.

## 2. Stack and conventions

| Area | What is in the repo |
| --- | --- |
| Framework | Next.js 15.5 App Router, React 19, TypeScript 5.7 strict, Turbopack in dev, `trailingSlash: true` |
| Data | PostgreSQL through Drizzle ORM 0.38. Production: Neon. Local: embedded PGlite in `.data/pglite` when `DATABASE_URL` is empty |
| Schema | One file, `src/server/db/schema.ts` (about 130 tables). Money is bigint paise, percentages are basis points, ids are prefixed text (`newId("ord")`) |
| Migrations | `migrations/0000…0081_*.sql` plus `meta/_journal.json`. Drizzle snapshots stop at 0044; later migrations are hand-written, idempotent SQL (`CREATE TABLE IF NOT EXISTS`). `scripts/embed-migrations.mjs` embeds them in the build |
| Validation | zod, with `parseJson` and `apiError` in `src/server/http.ts` |
| UI | Hand-written CSS in `src/styles/*.css`, lucide-react icons. No Tailwind and no component library. Shells: `AdminShell`, `PortalShell`, `FranchiseShell` |
| Brand tokens | `src/styles/brand.css`: navy `#051C46`, orange `#FE6519`, button orange `#C94A0A`, link blue `#0057B8`, font Archivo |
| Mutations | Server actions inside pages, and route handlers under `src/app/api/**` |
| Tests | Vitest 2.1, about 150 test files. Database tests run real SQL on in-memory PGlite with the project migrations |
| Lint | None. There is no ESLint config. The gates today are `npm run typecheck` and `npm test` |
| End-to-end | None. No Playwright or Cypress |
| i18n | No library. Client-facing copy is centralised in `src/server/content.ts` (`content_blocks`, with a locale column, "en" only) and in `src/lib/*` constants |
| Other | pdf-lib (PDFs), exceljs (Excel), nodemailer/imapflow (mailboxes), Anthropic SDK (AI support agent), an Android app in `android/` |

## 3. Auth, sessions and roles

- `src/server/auth/session.ts`: one `sessions` table, an httpOnly cookie per audience (`vs_cs` customer, `vs_ss` staff, `vs_fs` franchise), token stored as a SHA-256 hash, revocation supported (`revokeAllSessions`).
- `users.kind` is free text (`customer | staff | franchise`), unique on (kind, email) and (kind, mobile). Passwords use scrypt. Sign-in also by Google and by Firebase phone OTP.
- Staff roles are a Postgres enum with six values: owner, operations, finance, support, readonly, sales. The role-to-permission matrix is hard-coded in `src/server/auth/rbac.ts` (27 permissions). There are no scopes, no departments and no per-record rules, except CRM ("assigned to me" versus `crm.manage`).
- Guards: `requireStaff(perm)` for pages and `apiStaff(perm)` for APIs. Both are server-side. There is no `middleware.ts`.
- TOTP code exists (`totp.ts`, `/admin/mfa`), but `MFA_REQUIRED` is an empty list by the owner's decision of 24 Nov 2026. This conflicts with the prompt (Question 1).
- Staff management: `/admin/staff` invites a staff user with one of the six roles and can deactivate them (`users.active`).
- Impersonation ("Login as customer") is implemented and recorded on the session.

## 4. Foundation pieces that already exist

| Need in the prompt | What exists | Gap |
| --- | --- | --- |
| Audit log | `audit_log` table and `audit()` helper (actor, action, target, details) | No before/after convention, no reason field, nothing stops updates or deletes, no view-logging of sensitive fields |
| Job queue | `src/server/jobs/runner.ts`: Postgres queue, `FOR UPDATE SKIP LOCKED`, `dedupeKey`, exponential backoff, dead jobs with replay, stuck-job requeue. Runs in-process every 15 s or as `npm run worker` | Schedules are hard-coded in `scheduleSweeps()`. No rules in data, no run log per rule, no on/off switch |
| Run after commit | 36 uses of `db.transaction`; jobs are usually enqueued after the write | No outbox. An event written inside the transaction and dispatched afterwards has to be added |
| Email | `src/server/email/*`: Resend, templates and rules in tables, `email_logs` with retry, a development outbox that sends nothing | Templates are tied to client events. Dedupe is per job, not per event/template/recipient |
| WhatsApp | WATI, AiSensy and Meta Cloud adapters, `whatsapp_messages`, `notification_deliveries` with a unique dedupe key, a demo mode | Built for buyer notifications and CRM. No candidate or employee templates |
| In-app alerts | `in_app_alerts` (clients), `staff_alerts` (bell), FCM push for the Android app | No per-employee inbox |
| Private files | `src/server/storage.ts`: AES-GCM encryption before storage, S3-compatible bucket or local disk, signed links that expire in 5 minutes, upload type check by magic bytes (PDF, PNG, JPG up to 5 MB) | Link access is not logged per viewer. No document status workflow |
| Webhooks | `inbound_events` with a unique dedupe key; Razorpay checks the signature on the raw body and re-fetches the payment | The pattern is repeated per route. No shared helper |
| Feature switches | `feature_overrides`, plans and `resolveFeatures()` for client modules | Nothing for internal portal areas |

## 5. What exists for each area of the prompt

### Phase 1 — Hiring
Nothing exists: no vacancies, candidates, interviews, offers, signatures, employee KYC or employee records. Client KYC (`kyc_documents`, `/admin/kyc`) is a separate thing and stays separate.

### Phase 2 — Daily work
| Item | Exists today |
| --- | --- |
| My Day | Sales only: `/admin/crm/today` ("Aaj ka kaam") lists follow-ups due and WhatsApp replies |
| Tasks | None |
| Calls and follow-ups | Sales only: `crm_activities` of kind call, call outcomes, attempt counter, automatic next attempt time (`nextAttemptAt`), `next_follow_up_at` |
| Attendance | Not attendance, but related: `staff_presence` records first seen, last seen and active minutes per IST day (Team Live) |
| Leave, onboarding, self-service, payslips | None |
| Manager view | Sales only: Team Live and Sales Team pages |
| Daily digest | Tickets only: `tickets.digest` each morning |

### Phase 3 — Clients
| Item | Exists today | Main files |
| --- | --- | --- |
| Client home | Dashboard with status cards, wallet balance, COD-no-reply banner, onboarding banner | `src/app/portal/page.tsx`, `src/server/portal/buckets.ts` |
| Create shipment | Single form with saved warehouses, saved buyers and products, pincode lookup, quote comparison, booking, label | `src/components/portal/CreateShipment.tsx`, `src/server/orders/create*.ts`, `src/server/quotes/service.ts`, `src/server/booking/service.ts` |
| Recommended courier | Auto-assign rules with conditions and a preference order | `src/server/auto-assign.ts`, `/portal/settings/auto-assign` |
| Bulk | CSV and Excel upload, template, row validation, 1,000 rows maximum, bulk labels and manifests | `src/server/orders/bulk.ts`, `src/components/portal/BulkUpload.tsx` |
| Store import | Shopify, WooCommerce and Amazon connections, marketplace report import, scheduled sync | `src/server/stores/*` |
| Tracking | Courier polling every 30 minutes plus tracking webhooks, branded tracking page, buyer WhatsApp and email at milestones | `src/server/tracking/*`, `src/server/whatsapp/service.ts`, `src/server/email/shipment-emails.ts` |
| NDR and RTO | NDR cases, reattempt / change address / return, buyer WhatsApp, optional AI call, RTO charges | `src/server/ndr/service.ts`, `/portal/ndr` |
| Money | Wallet ledger, recharge by Razorpay, Cashfree or manual proof, COD remittance and statements, GST invoices, weight disputes with evidence, report exports | `src/server/ledger/*`, `src/server/payments/*`, `src/server/cod/*`, `src/server/gst/*`, `src/server/weight/*` |
| Support | Tickets with attachments and rating, support chat, AI support agent, courier tickets | `src/server/support/*` |
| Onboarding | Steps: profile → KYC → review → active | `src/server/onboarding.ts`, `/portal/onboarding` |
| APIs to keep stable | `/api/v1/*` (public API with an OpenAPI file), `/api/mobile/v1/*` (Android app), `/api/portal/*`, outbound client webhooks | |

Gaps for Phase 3: no low-wallet alert rule, no NDR deadline reminder, no ticket SLA or routing fields, no "ticket from this shipment" shortcut on every shipment screen, no guided first-run checklist tied to the Sales handoff, and the home screen is not organised around "what needs action today".

### Phase 4 — Departments
| Department | Exists today |
| --- | --- |
| HR | Nothing |
| Marketing | Meta lead ads intake (`/api/webhooks/meta-leads`, polling), Meta ad spend sync into `business_expenses`, franchise campaigns. No campaign calendar, approvals or budget requests |
| Finance | Wallets, recharges, COD remittance and reconciliation, courier bills and payments, GST documents, P&L, business expenses, sales commission payouts. No payroll, no maker-checker, no approval thresholds |
| Sales | CRM leads with source, volume, current courier, temperature, call queue, follow-ups, round-robin assignment, WhatsApp chat, commission and earnings. No quotes, no rate-exception approvals, no lost-reason field, no formal handoff record |

### Phase 5 — Owner dashboard
`/admin` has an operations dashboard and `/admin/pnl` has profit and loss. There is no owner view across hiring, attendance, approvals and spend.

## 6. Background jobs running today

Registered in `src/server/jobs/handlers.ts`: booking reconcile, tracking poll, POD fetch, warehouse sync, automatic pickup, COD confirmation send / cancel / remittance email, WhatsApp send and events, NDR WhatsApp and AI call, store sync and tracking push, cart recovery, store promotions, Meta leads poll and ingest, CRM auto-intro, webhook retry, report export, ticket notify and daily digest, support agent inbox and follow-ups, weight sync and reconcile, partner risk history. Health is exposed at `/api/public/jobs-health`.

## 7. Integrations present

Couriers: Shipmozo, Delhivery B2C and B2B, Shiprocket, Shiporax, Shypfy, Velocity, India Post, and a deterministic demo provider. Payments: Razorpay, Cashfree, manual UPI proof. Messaging: Resend email, WATI, AiSensy, Meta WhatsApp Cloud, Bolna AI calls, FCM push. Sign-in: Google OAuth, Firebase phone OTP. Marketing: Meta Ads, Meta Lead Ads, Meta Pixel, Google Analytics. Stores: Shopify, WooCommerce, Amazon SP-API. AI: Anthropic. Provider keys are stored encrypted in the database and managed in Admin → API Keys & Services.

Not present: any e-signature provider, any SMS provider that I could confirm in code, any payroll or HR system.

## 8. Deployment

- `docs/HOSTING-HOSTINGER.md`: the live site runs on Hostinger Web Apps from the `main` branch and **redeploys on every push to `main`**.
- On start, `src/instrumentation.ts` runs `src/server/db/release.ts`, which **applies all pending migrations automatically** under an advisory lock.
- So merging portal work into `main` and pushing is the same as deploying it and migrating the production database. Portal branches must stay off `main` until you approve (Question 2).

## 9. Risks

1. **Push to `main` deploys and migrates production.** Controlled by keeping phases on branches and by putting every portal route behind an off-by-default switch.
2. **Live providers are configured.** If the Resend or WhatsApp keys are on in a database, the existing send functions send for real. The portal notification service needs its own mock/live switch that defaults to mock, separate from the client notification settings.
3. **MFA was deliberately switched off** for staff on 24 Nov 2026. The prompt requires it for privileged roles.
4. **Staff roles are a Postgres enum.** Adding values is easy but cannot be undone cleanly. The plan avoids touching the enum.
5. **`audit_log` is not append-only** at the database level.
6. **Schema file size.** `schema.ts` is about 2,500 lines. Portal tables will go in a new file that the schema re-exports, so existing imports keep working.
7. **No lint and no browser test tooling.** "Lint passes" cannot be reported honestly today, because there is no linter.
8. **Mixed language in staff screens.** Some sales screens use Hinglish labels ("Aaj ka kaam", "Call pe"). The portal will use plain English with centralised strings, so Hindi can be added properly later.
9. **Low memory on the development PC** is noted in `docs/ACCEPTANCE.md` (about 0.8 GB free, which is why dev uses Turbopack). Large test runs and builds may be slow.

## 10. State of this checkout

- Current branch: `fix/wa-delivery-failure-reason`. You chose to keep Phase 0 documents on this branch.
- **Git could not be run in this session.** Every `git` command fails with `BUG (fork bomb)`: the Git for Windows install is missing its core program (`mingw64\bin\git.exe` does not exist). I read branch names from the `.git` folder directly, but I could not check for uncommitted changes, and I cannot commit or create branches until Git is repaired (reinstalling Git for Windows should fix it).
- Baseline of the existing checks, before any portal code: see the end of `01-plan.md`, section 9.
