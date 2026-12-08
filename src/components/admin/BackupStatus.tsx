"use client";
import { useCallback, useEffect, useState } from "react";

type Day = { day: string; bytes: number | null };
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Admin → Integrations: the nightly encrypted database backups of the last 7 days, and "Back up now". */
export function BackupStatus({ canRun }: { canRun: boolean }) {
  const [days, setDays] = useState<Day[] | null>(null);
  const [info, setInfo] = useState<{ driver: string; keepDays: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/backup/");
      const j = await r.json();
      if (r.ok) { setDays(j.days); setInfo({ driver: j.driver, keepDays: j.keepDays }); }
      else setMsg({ ok: false, text: j?.error?.message ?? `HTTP ${r.status}` });
    } catch { setMsg({ ok: false, text: "Could not reach the server" }); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/admin/backup/", { method: "POST" });
      const j = await r.json();
      if (!r.ok) setMsg({ ok: false, text: j?.error?.message ?? `HTTP ${r.status}` });
      else if (j.status === "made") setMsg({ ok: true, text: `Backup made: ${j.info.rows.toLocaleString("en-IN")} rows from ${j.info.tables} tables, ${size(j.info.bytes)}.` });
      else setMsg({ ok: true, text: j.status === "exists" ? "Today's backup is already there." : "A backup is running right now." });
      await load();
    } catch { setMsg({ ok: false, text: "Could not reach the server" }); }
    finally { setBusy(false); }
  }
  const latest = days?.find((d) => d.bytes !== null);
  const missedYesterday = days && days.length > 1 && days[0].bytes === null && days[1].bytes === null;
  return (
    <section className="card mb16" style={{ padding: 16 }}>
      <div className="row between" style={{ gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: 16, margin: 0 }}>Database backup</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            Every night after 2 AM a full, encrypted copy of the database is saved in the private bucket and kept for {info?.keepDays ?? 30} days.
            {info?.driver === "disk" ? <> <b>No bucket is set, so copies stay on this server&apos;s disk and are lost on redeploy.</b></> : null}
          </p>
        </div>
        {canRun && <button type="button" className="btn btn-outline btn-sm" onClick={run} disabled={busy}>{busy ? "Backing up…" : "Back up now"}</button>}
      </div>
      {days && (
        <p className={`small ${missedYesterday ? "err" : ""}`} style={{ margin: "8px 0 0" }}>
          {latest ? <>Latest: <b>{latest.day}</b> ({size(latest.bytes!)}). </> : <>No backup yet. </>}
          {missedYesterday ? "No backup for today or yesterday — press Back up now and tell the developer. " : null}
          <span className="muted">Last 7 days: {days.map((d) => `${d.day.slice(8)}/${d.day.slice(5, 7)} ${d.bytes !== null ? "✓" : "–"}`).join("  ")}</span>
        </p>
      )}
      {msg && <p className={`small ${msg.ok ? "t-credit" : "err"}`} role="status" style={{ marginTop: 8 }}>{msg.ok ? "✓ " : "✗ "}{msg.text}</p>}
    </section>
  );
}
