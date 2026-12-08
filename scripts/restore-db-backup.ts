/**
 * Database backup: check one, or put one back.
 *
 *   Check (reads only, safe):   tsx ... scripts/restore-db-backup.ts check 2026-12-09
 *   Restore (DESTROYS the data in DATABASE_URL and replaces it with the backup):
 *                               tsx ... scripts/restore-db-backup.ts restore 2026-12-09 --host <database host>
 *
 * tsx ... = npx tsx --tsconfig tsconfig.json --require ./scripts/stub-server-only.cjs
 * Needs the same APP_ENCRYPTION_KEY and S3_* values as the live site (and DATABASE_URL for restore).
 * Restore into a NEW empty database first (start the app once on it, or npm run db:migrate, so the tables exist),
 * look at it, and only then point the site at it. --host must repeat the host in DATABASE_URL, as a guard against
 * restoring over the wrong database.
 */
import { loadBackup, readDump, restoreDatabase } from "../src/server/backup/db-backup";

async function main() {
  const [mode, day, flag, host] = process.argv.slice(2);
  if (!/^(check|restore)$/.test(mode ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) throw new Error("Usage: restore-db-backup.ts check|restore YYYY-MM-DD [--host <database host>]");
  const data = await loadBackup(day);
  const dump = readDump(data);
  const rows = [...dump.tables.values()].reduce((n, t) => n + t.length, 0);
  console.log(`Backup ${day}: taken ${dump.takenAt}, ${dump.tables.size} tables, ${rows} rows, ${data.length} bytes (encrypted).`);
  if (mode === "check") {
    for (const [t, l] of dump.tables) if (l.length) console.log(`  ${t}: ${l.length}`);
    return;
  }
  const target = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).hostname : "";
  if (!target) throw new Error("DATABASE_URL is not set");
  if (flag !== "--host" || host !== target) throw new Error(`Refusing to restore: pass --host ${target} to confirm you mean this database. ALL its current data will be replaced.`);
  const r = await restoreDatabase(data);
  console.log(`Restored ${r.rows} rows into ${r.tables} tables on ${target}.`);
}
main().then(() => process.exit(0), (e) => { console.error((e as Error).message); process.exit(1); });
