import "server-only";
import { createGzip, gunzipSync } from "node:zlib";
import { getDb } from "@/server/db/client";
import { decryptBytes, encryptBytes } from "@/server/security/crypto";
import { BACKUP_ROW } from "@/server/stores/amazon-data";
import { blobSize, deleteBlob, getBlob, putBlob } from "@/server/storage";

/**
 * Daily database backup (owner 2026-12-09: Neon's free plan can only go back 6 hours).
 * Every night the whole `public` schema is read in ONE read-only snapshot, gzipped, encrypted (AES-256-GCM,
 * APP_ENCRYPTION_KEY) and stored in the private bucket as db-backups/YYYY-MM-DD.vsb — a different company and
 * place than the database itself. Kept for KEEP_DAYS days. Restore: scripts/restore-db-backup.ts.
 *
 * File format (after decrypt + gunzip), one item per line:
 *   #vishwaship-db-backup 1 <ISO time>
 *   #table <name>          then one row per line, exactly as PostgreSQL's row_to_json printed it
 *   #seq <name> <last value>
 */
/** Buyer details of Amazon API orders are left out of every backup (stores/amazon-data.ts). */
export const KEEP_DAYS = 30;
const BATCH = 2000;
/** Tables with files inside their rows: a few at a time, else thousands of photos would fill the server's memory. */
const SMALL_BATCH: Record<string, number> = { store_media: 10 };

type Q = (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
type PgPool = { connect(): Promise<{ query: Q; release(): void }> };
type Lite = { transaction<T>(fn: (tx: { query: Q }) => Promise<T>): Promise<T> };

/** Run `fn` in one transaction on a single connection (node-postgres pool in production, PGlite locally). */
async function inTx<T>(begin: string, fn: (q: Q) => Promise<T>): Promise<T> {
  const client = ((await getDb()) as unknown as { $client: PgPool | Lite }).$client;
  if ("connect" in client) {
    const c = await client.connect();
    try {
      await c.query(begin);
      const out = await fn((t, p) => c.query(t, p));
      await c.query("commit");
      return out;
    } catch (e) {
      try { await c.query("rollback"); } catch { /* connection already broken */ }
      throw e;
    } finally { c.release(); }
  }
  return client.transaction((tx) => fn((t, p) => tx.query(t, p)));
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
export const backupKey = (day: string) => `db-backups/${day}.vsb`;
/** Calendar day in India (YYYY-MM-DD). */
export const istDay = (at = new Date()) => new Date(at.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

export type DumpInfo = { tables: number; rows: number; bytes: number };

/** The whole database as one encrypted buffer. */
export async function dumpDatabase(now = new Date()): Promise<{ data: Buffer; info: DumpInfo }> {
  const gz = createGzip({ level: 6 });
  const parts: Buffer[] = [];
  gz.on("data", (c: Buffer) => parts.push(c));
  const ended = new Promise<void>((resolve, reject) => { gz.on("end", resolve); gz.on("error", reject); });
  const write = (s: string) => new Promise<void>((resolve) => { if (gz.write(s)) resolve(); else gz.once("drain", () => resolve()); });

  let tables = 0, rows = 0;
  await inTx("begin isolation level repeatable read read only", async (q) => {
    await write(`#vishwaship-db-backup 1 ${now.toISOString()}\n`);
    const names = (await q("select tablename from pg_tables where schemaname = 'public' order by tablename")).rows.map((r) => String(r.tablename));
    for (const name of names) {
      await write(`#table ${name}\n`);
      await q(`declare vs_backup no scroll cursor for select ${BACKUP_ROW[name] ?? "row_to_json(t)::text"} as j from public.${ident(name)} t`);
      const size = SMALL_BATCH[name] ?? BATCH;
      for (;;) {
        const batch = (await q(`fetch ${size} from vs_backup`)).rows;
        if (batch.length) await write(batch.map((r) => String(r.j)).join("\n") + "\n");
        rows += batch.length;
        if (batch.length < size) break;
      }
      await q("close vs_backup");
      tables++;
    }
    for (const s of (await q("select sequencename, last_value from pg_sequences where schemaname = 'public' and last_value is not null")).rows) await write(`#seq ${s.sequencename} ${s.last_value}\n`);
  });
  gz.end();
  await ended;
  const data = encryptBytes(Buffer.concat(parts));
  return { data, info: { tables, rows, bytes: data.length } };
}

/** Decrypt and unpack a backup into its lines, with a count per table (no database needed). */
export function readDump(data: Buffer): { takenAt: string; tables: Map<string, string[]>; seqs: Array<[string, string]> } {
  const lines = gunzipSync(decryptBytes(data)).toString("utf8").split("\n");
  const head = /^#vishwaship-db-backup 1 (\S+)$/.exec(lines[0] ?? "");
  if (!head) throw new Error("Not a Vishwaship database backup");
  const tables = new Map<string, string[]>();
  const seqs: Array<[string, string]> = [];
  let cur: string[] | null = null;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    if (l.startsWith("#table ")) { cur = []; tables.set(l.slice(7), cur); }
    else if (l.startsWith("#seq ")) { const [, n, v] = l.split(" "); seqs.push([n, v]); }
    else if (cur) cur.push(l);
    else throw new Error("Backup file is damaged (row before any table)");
  }
  return { takenAt: head[1], tables, seqs };
}

/**
 * Put a backup back: every table in the backup is emptied and refilled, in one transaction (all or nothing).
 * The target must already have the tables (start the app once, or run db:migrate). DESTROYS the current data.
 */
export async function restoreDatabase(data: Buffer): Promise<DumpInfo> {
  const dump = readDump(data);
  let rows = 0, tables = 0;
  await inTx("begin", async (q) => {
    // no foreign-key checks while loading: tables arrive in alphabetical order, not dependency order
    await q("set local session_replication_role = replica");
    const existing = new Set((await q("select tablename from pg_tables where schemaname = 'public'")).rows.map((r) => String(r.tablename)));
    const present = [...dump.tables.keys()].filter((t) => existing.has(t));
    if (!present.length) throw new Error("The target database has none of the backup's tables. Run the migrations first.");
    await q(`truncate ${present.map((t) => `public.${ident(t)}`).join(", ")} cascade`);
    for (const t of present) {
      const lines = dump.tables.get(t)!;
      const cols = (await q("select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position", [t]))
        .rows.map((r) => ident(String(r.column_name))).join(", ");
      for (let i = 0; i < lines.length; i += 500) {
        await q(`insert into public.${ident(t)} (${cols}) select ${cols} from json_populate_recordset(null::public.${ident(t)}, $1::json)`, [`[${lines.slice(i, i + 500).join(",")}]`]);
      }
      rows += lines.length;
      tables++;
    }
    for (const [name, value] of dump.seqs) await q("select setval($1::regclass, $2::bigint)", [`public.${ident(name)}`, value]);
  });
  return { tables, rows, bytes: data.length };
}

let running = false;
export const backupRunning = () => running;

/**
 * Make today's backup unless it is already in storage. Safe to call again and again (the job retries call it).
 * After a good upload the copies older than KEEP_DAYS are removed.
 */
export async function runDailyBackup(now = new Date()): Promise<{ status: "made" | "exists" | "busy"; day: string; info?: DumpInfo; ms?: number }> {
  const day = istDay(now);
  if (running) return { status: "busy", day };
  running = true;
  try {
    if (await blobSize(backupKey(day)) !== null) return { status: "exists", day };
    const t0 = Date.now();
    const { data, info } = await dumpDatabase(now);
    await putBlob(backupKey(day), data);
    const stored = await blobSize(backupKey(day));
    if (stored !== data.length) throw new Error(`Backup upload is incomplete (${stored ?? 0} of ${data.length} bytes)`);
    // drop the copies that fell out of the window (looks two weeks past it, so a few missed nights do not leave strays)
    for (let d = KEEP_DAYS; d < KEEP_DAYS + 14; d++) {
      try { await deleteBlob(backupKey(istDay(new Date(now.getTime() - d * 86_400_000)))); } catch (e) { console.error("[db backup] cleanup", (e as Error).message); }
    }
    return { status: "made", day, info, ms: Date.now() - t0 };
  } finally { running = false; }
}

/** The last `days` days, newest first: size of each day's backup, or null when there is none. */
export async function backupStatus(days = 7, now = new Date()): Promise<Array<{ day: string; bytes: number | null }>> {
  const out: Array<{ day: string; bytes: number | null }> = [];
  for (let d = 0; d < days; d++) {
    const day = istDay(new Date(now.getTime() - d * 86_400_000));
    out.push({ day, bytes: await blobSize(backupKey(day)) });
  }
  return out;
}

export const loadBackup = (day: string) => getBlob(backupKey(day));
