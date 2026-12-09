# Runbook — team portal

For the technical person. Short steps for the things that must be done carefully.
`tsx …` below means: `npx tsx --tsconfig tsconfig.json --require ./scripts/stub-server-only.cjs`

## 1. What is where

- Code: `src/app/team`, `src/app/apply`, `src/app/candidate`, `src/server/team`, `src/lib/team`, `src/components/team`, `src/styles/team.css`.
- Branches: `portal/phase-1` … `portal/phase-5`. Each contains the earlier ones. **`portal/phase-5` is the one to merge.** Nothing is merged to `main` yet.
- Database: migrations `0083` to `0088`. Each has a hand-run rollback in `migrations/rollback/`.
- Switches (table `pricing_settings`): `internal_portal` (the whole portal), `team_delivery_mode` (practice or live messages), `client_daily_work` (Phase 3 client screens).
- Uploaded files (CVs, KYC, payslips, bills): private storage, never the database.

## 2. Backup and restore

The site makes one encrypted backup of the whole database every night (`db-backups/YYYY-MM-DD.vsb`, kept 30 days). The portal's tables are inside it. Uploaded files are **not**; they stay in private storage.

**Check a backup (reads only, safe):**

```
tsx … scripts/restore-db-backup.ts check 2026-12-09
```

It prints the tables and row counts. Do this before every deploy that runs a migration.

**Make one now:** Team → Admin → Data and downloads → "Make today's backup now" (Super Admin).

**Restore (replaces ALL data in the target database):**

1. Create a **new, empty** database. Never restore over the live one first.
2. Point `DATABASE_URL` at the new database and run `npm run db:migrate` so the tables exist.
3. `tsx … scripts/restore-db-backup.ts restore 2026-12-09 --host <host of the new database>`. The `--host` must repeat the host in `DATABASE_URL`; this is the guard against the wrong database.
4. Start the site against the new database on a test address. Check sign-in, a wallet balance, a shipment and a team page.
5. Only then point the live site at it.

Needs the same `APP_ENCRYPTION_KEY` and `S3_*` values as the live site. Without the key a backup cannot be read. Keep a copy of the key outside the server.

A restore brings back personal data that was removed under the keeping-period rule after the backup day. Run the removal again afterwards (Admin → Data and downloads).

## 3. Deploying a migration

1. Check last night's backup (section 2).
2. Merge to `main` and push to the deploy remote. The deploy applies pending migrations by itself. All portal migrations use `IF NOT EXISTS` and only add things, so running one twice is safe.
3. About 5 minutes later, open `/api/public/version/` and confirm the build time.
4. Open `/api/public/jobs-health`. Then open `/team/admin/automation/` and confirm there are no new failures.

Build note for the host: it skips devDependencies, so any `@types/*` a build needs must be in `dependencies`.

## 4. Rolling back

Pick the smallest step that solves the problem.

| Step | What it does | Data lost |
|---|---|---|
| A. Admin console → Services → Team portal switch → off (sets `internal_portal` to `{"on":false}`) | Portal pages and its background work stop at once | None |
| B. Set `team_delivery_mode` to `{"mode":"mock"}` | Portal stops sending real email | None |
| C. Revert the merge commit on `main` and push | Old code runs again. The new tables stay and are simply unused | None |
| D. Run a rollback SQL file by hand | Drops what that migration added | Everything entered in those tables |

For D, run the files **newest first**, each only if needed, after a backup:

```
migrations/rollback/0088_team_owner.down.sql        export log, removal record, removed_at marker
migrations/rollback/0087_team_departments.down.sql  HR, Marketing, Sales, Finance workspaces
migrations/rollback/0086_client_daily_work.down.sql client daily-work columns and tables
migrations/rollback/0085_team_daily_work.down.sql   tasks, calls, attendance, leave
migrations/rollback/0084_team_hiring.down.sql       hiring
migrations/rollback/0083_team_foundation.down.sql   roles, approvals, audit, automation
```

After D, also remove that migration's row from the migrations table, or revert the code first (step C), otherwise the next deploy will not re-apply it. Rollbacks 0087 and 0088 are tested automatically (they remove exactly what was added and leave existing rows alone).

## 5. When something is wrong

| What you see | Look at | Usual cause and fix |
|---|---|---|
| Reminders, escalations or daily tasks stopped | `/api/public/jobs-health`, then Team → Admin → Automation | The job runner is not running. Start it. Failed runs have a Retry button |
| "Today's backup: Missing" on the Owner dashboard | Admin → Data and downloads | Job runner down, or storage keys wrong. Press "Make today's backup now" and read the message |
| A person cannot open a page | Admin → People, then Admin → Permissions | Role or department missing. "Preview as role" shows what they see |
| A code email does not arrive | Site email settings | Email transport. The second step also accepts an authenticator app if the person has one |
| An approval is stuck | Approvals → open it | The decider is away: set a stand-in under Admin → People. Nobody can approve their own request |
| Payroll cannot be prepared | HR → Salary on record | No approved salary for those people, or attendance not confirmed by HR |
| A download is refused | Admin → Data and downloads | Daily limit reached. Raise the limit, or wait a day |
| Salaries show as unreadable | Server environment | `APP_ENCRYPTION_KEY` was changed. Put the old key back. Do not re-enter salaries |

## 6. Routine

- Daily, automatic: backup; reminders; escalations.
- Monthly, by the Super Admin: remove candidates past the keeping period; glance at the download log.
- Quarterly: review salary / KYC / bank grants; test one restore into an empty database.
- Before any change to environment values: copy `APP_ENCRYPTION_KEY` somewhere safe first.

## 7. Running it on your own computer

```
set PGLITE_DIR=./.data/pglite-team-check   (and leave DATABASE_URL empty)
npx tsx scripts/migrate.mts
npx tsx scripts/seed.mts
tsx … scripts/team-demo.ts
node .claude/team-preview.cjs              (port 3100)
```

Both scripts refuse to run against a real database. Demo logins are written to `.data/team-demo-credentials.txt` (never committed). Tests: `npx vitest run src/server/team src/server/portal src/lib/team`.
