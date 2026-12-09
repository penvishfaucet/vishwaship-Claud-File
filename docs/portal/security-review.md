# Security review — team portal (Phase 5)

Date: 10 Dec 2026. Scope: everything under `/team`, `/apply`, `/candidate`, `/api/team` and `src/server/team`. Done by reading the code, by an automatic review test, and in the browser on the local demo.

## Found and fixed in this phase

| # | Finding | Risk | Fix |
|---|---|---|---|
| 1 | In practice mode the confirmation code (second step, candidate sign-in) was shown on screen. If the live site were left in practice mode, anyone holding a signed-in session could pass the second step without the email | High | New rule `codeOnScreen` in [settings.ts](../../src/server/team/settings.ts): a code is shown only when the site is **not** the live site **and** practice mode is on. On the live site it is always emailed. Tested |
| 2 | Uploaded expense bills and campaign creatives could be stored but there was no checked way to open them | Medium (people would ask for files outside the portal) | `expenseFileLink` and `creativeFileLink` check the person's access to that record, then issue the usual 5-minute signed link. Buttons added |
| 3 | The first draft of the owner dashboard showed company-wide hiring numbers to a department manager who was given the page | Medium | The hiring part appears only for a person whose employee scope is the whole company. Tested |
| 4 | Downloads had no limit and no single record | Medium | Every download goes through one place ([exports.ts](../../src/server/team/owner/exports.ts)): permission and data scope, a daily limit per person, a row limit per file, a row in the download log, and an audit entry, also when refused |
| 5 | Practice/live message switch could only be changed in the database | Low | Super Admin only, with a reason and the second step. Live can be switched on only on the live site |
| 6 | Several lists had no upper limit | Low (slow pages) | Limits added (500 people, 1,000 creatives and budgets, 60 payslips) and five indexes in migration 0088 |

## Checked and found in order

- **Every page, button and API route checks permission on the server.** The automatic test [security.test.ts](../../src/server/team/owner/security.test.ts) reads every team page, action file and API route and fails if one has no check. The menu hiding a link is never the only protection.
- **Data scope**: a person sees their own department or their own records; lists, single records, files and downloads all use the same scope rule.
- **Protected fields** (salary, KYC, bank): hidden unless granted, also when the service is called directly; salary is stored encrypted; none of them is ever in a download or the audit log; each view is recorded.
- **Second step** before: protected fields, permission changes, offer and salary approval, payroll release, personal-data removal, switching to live messages.
- **Nobody approves their own request**; payroll needs three different people.
- **Files**: private storage, opened only through signed links that expire in 5 minutes, after an access check.
- **Downloads (CSV)**: cells that start with `=`, `+`, `-` or `@` are made safe, so a spreadsheet cannot run them as formulas.
- **Audit log**: append-only; no screen or service edits or deletes it.
- **Public pages** (`/apply`, `/candidate`): rate-limited; candidates see only their own application; sign-in codes are single-use and expire.
- **Secrets**: none in the code or the documents. No new environment value was added.
- **Existing customer, franchise and admin pages**: not changed by the portal.

## Not done (be aware)

| Item | Why | Suggested |
|---|---|---|
| No outside penetration test | Outside the scope of this build | Before real salary data is entered, have an outside person test the live site |
| Second step by email code is weaker than an authenticator app | Owner's choice (Q1) keeps it simple | Ask Super Admins and Finance to set up the authenticator app |
| A staff login is switched off in the Admin console, not from the portal | The portal reuses the existing staff login | Do both on the person's last day (see admin guide) |
| Removed candidate data still exists in backups for up to 30 days | Backups are whole-database copies | Stated on the page; run removal again after any restore |
| Accessibility measured by eye, not with a tool | No tool was added | Run a checker on the live site |
