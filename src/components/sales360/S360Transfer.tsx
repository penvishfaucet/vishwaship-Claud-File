"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { get, post } from "@/components/crm-app/ui";
import { Sheet } from "./S360Work";

type Person = { id: string | null; name: string; active: boolean; total: number; stages: Record<string, number> };
type Data = { from: Person[]; to: Array<{ id: string; name: string; openLeads: number }>; stages: Array<{ key: string; label: string }> };
type Job = { id: string; total: number; done: number; changed: number; failed: number; status: string };
const n = (x: number) => x.toLocaleString("en-IN");

/**
 * Transfer leads (owner / sales manager): every lead of one salesman — all steps or only the ticked ones — moves to
 * another salesman. Runs as a bulk job (server/crm-app/bulk.ts), so any number of leads works and it finishes even when
 * the screen is closed. People who left are in the "From" list as long as they still own leads.
 */
export function TransferLeads({ from: first = "", label = "⇄ Transfer leads" }: { from?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="s3-btn sm" onClick={() => setOpen(true)}>{label}</button>
      {open && <TransferSheet first={first} close={() => setOpen(false)} />}
    </>
  );
}

function TransferSheet({ first, close }: { first: string; close: () => void }) {
  const router = useRouter();
  const [d, setD] = useState<Data | null>(null);
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState("");
  const [stages, setStages] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    get<Data>("transfer").then((x) => { if (!gone.current) setD(x); }).catch((e) => setErr((e as Error).message));
    return () => { gone.current = true; };
  }, []);

  const src = d?.from.find((p) => p.id === from);
  const target = d?.to.find((p) => p.id === to);
  const count = src ? (stages.length ? stages.reduce((x, k) => x + (src.stages[k] ?? 0), 0) : src.total) : 0;
  const withConverted = !!src?.stages.converted && (!stages.length || stages.includes("converted"));

  const follow = async (id: string) => {
    for (;;) {
      const s = await post<Job>({ op: "bulk_step", id });
      if (gone.current) return;
      setJob(s);
      if (s.status === "done") { router.refresh(); return; }
      await new Promise((r) => setTimeout(r, 300));
    }
  };
  const act = async (f: () => Promise<{ id: string; total: number }>) => {
    setBusy(true); setErr("");
    try {
      const r = await f();
      setJob({ id: r.id, total: r.total, done: 0, changed: 0, failed: 0, status: "running" });
      await follow(r.id);
    } catch (e) { if (!gone.current) setErr((e as Error).message); }
    if (!gone.current) setBusy(false);
  };
  const start = () => act(() => post({ op: "bulk_start", spec: {
    kind: "assign", mode: "one", to: [to], filter: { owner: from, ...(stages.length ? { stages: stages.join(",") } : {}) },
    reason: reason.trim() || `Transfer: ${src?.name} → ${target?.name}`,
  } }));

  if (job) return (
    <Sheet title={job.status === "done" ? "Transfer finished" : "Transferring…"} onClose={close}>
      <progress className="s3w-progress" max={job.total || 1} value={job.done} aria-label="Transfer progress" />
      <p role="status"><b>{n(job.changed)}</b> of {n(job.total)} leads moved: {src?.name} → {target?.name}{job.failed ? ` · ${job.failed} failed` : ""}</p>
      {job.status === "done"
        ? <div className="row" style={{ gap: 8 }}>
          {job.failed > 0 && <button className="s3-btn" disabled={busy} onClick={() => act(() => post({ op: "bulk_retry", id: job.id }))}>Retry {job.failed} failed</button>}
          <button className="s3-btn pri" style={{ flex: 1 }} onClick={close}>Done</button>
        </div>
        : <p className="s3-muted">You can close this — the transfer continues by itself.</p>}
      {err && <p className="s3-msg err" role="alert">{err} — the transfer continues by itself.</p>}
    </Sheet>
  );
  return (
    <Sheet title="Transfer leads" onClose={close}>
      {!d ? (err ? <p className="s3-msg err" role="alert">{err}</p> : <p className="s3-muted">Loading…</p>) : <>
        <div className="field"><label htmlFor="tr-from">From</label>
          <select id="tr-from" className="select" value={from} onChange={(e) => { setFrom(e.target.value); setStages([]); if (e.target.value === to) setTo(""); }}>
            <option value="">Whose leads?</option>
            {d.from.filter((p) => p.id).map((p) => <option key={p.id} value={p.id!}>{p.name}{p.active ? "" : " (left)"} — {n(p.total)} leads</option>)}
          </select></div>
        {first && !src && from === first && <p className="s3-muted">This person has no leads to transfer.</p>}
        {src && <>
          <div className="s3-muted" style={{ marginTop: 12 }}>Which step?</div>
          <div className="s3-chips">
            <button type="button" className={`s3-chip ${!stages.length ? "on" : ""}`} aria-pressed={!stages.length} onClick={() => setStages([])}>All steps ({n(src.total)})</button>
            {d.stages.filter((s) => src.stages[s.key]).map((s) => {
              const on = stages.includes(s.key);
              return <button key={s.key} type="button" className={`s3-chip ${on ? "on" : ""}`} aria-pressed={on} onClick={() => setStages(on ? stages.filter((x) => x !== s.key) : [...stages, s.key])}>{s.label} ({n(src.stages[s.key])})</button>;
            })}
          </div>
        </>}
        <div className="field" style={{ marginTop: 12 }}><label htmlFor="tr-to">To</label>
          <select id="tr-to" className="select" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Who gets them?</option>
            {d.to.filter((p) => p.id !== from).map((p) => <option key={p.id} value={p.id}>{p.name} ({n(p.openLeads)} open)</option>)}
          </select></div>
        <div className="field" style={{ marginTop: 12 }}><label htmlFor="tr-why">Reason (optional)</label>
          <input id="tr-why" className="input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></div>
        <p className="s3-muted" style={{ margin: "12px 0" }}>Steps, notes, calls, chats and follow-ups stay on the lead. Open promises and planned meetings go to the new salesman.
          {withConverted ? " Converted leads: the customer's commission stays with the present salesman; the converted count in targets and reports moves." : ""}</p>
        {err && <p className="s3-msg err" role="alert">{err}</p>}
        <button className="s3-btn pri" style={{ width: "100%" }} disabled={busy || !src || !target || !count} onClick={start}>
          {src && target ? `Transfer ${n(count)} lead${count === 1 ? "" : "s"}: ${src.name} → ${target.name}` : "Transfer"}</button>
      </>}
    </Sheet>
  );
}
