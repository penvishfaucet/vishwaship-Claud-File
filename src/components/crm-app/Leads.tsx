"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Phone, MessageCircle } from "lucide-react";
import { type Me, Chips, Empty, Loading, Sheet, Tag, fmtT, get, isAdmin, post, QUALITY_TONE, STAGE_TONE, until, useAct, useToast, useView } from "./ui";

const ADMIN_VIEWS = [{ key: "all", label: "All" }, { key: "unassigned", label: "Unassigned" }, { key: "new", label: "New" }, { key: "due", label: "Due today" }, { key: "sla", label: "SLA breached" }, { key: "won", label: "Converted" }, { key: "lost", label: "Closed" }] as const;
const EXEC_VIEWS = [{ key: "all", label: "My leads" }, { key: "new", label: "New" }, { key: "due", label: "Due today" }, { key: "won", label: "Converted" }, { key: "lost", label: "Closed" }] as const;
const X_LABEL: Record<string, string> = {
  untouched: "Untouched", assigned_today: "Assigned today", unanswered: "Unanswered WhatsApp", pending_fu: "Pending follow-ups", overdue_fu: "Overdue follow-ups", hot: "Hot",
  converted_period: "Converted (period)", accounts_period: "Accounts (period)", kyc_pending: "KYC pending", first_ship_pending: "First shipment pending", high_volume: "High volume",
};
const STAGES = [{ key: "", label: "Any stage" }, { key: "new", label: "New" }, { key: "potential", label: "Potential" }, { key: "follow_up", label: "Follow-up" }, { key: "interested", label: "Interested" }, { key: "recharge_pending", label: "Recharge pending" }, { key: "converted", label: "Converted" }, { key: "closed", label: "Closed" }];

/** Lead list (server paging) — and, for admins, bulk select / assign for any number of leads (select all matching, exclude, preview, progress). */
export function LeadList({ me }: { me: Me }) {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const admin = isAdmin(me);
  const p = (k: string) => sp?.get(k) ?? "";
  const filter = { view: p("view") || "all", q: p("q"), stage: p("stage"), quality: p("quality"), source: p("source"), owner: p("owner"), campaign: p("campaign"), sort: p("sort"), x: p("x"), period: p("period"), from: p("from"), to: p("to") };
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<any[]>([]);
  const v = useView("leads", { ...filter, page });
  useEffect(() => { if (v.data) setRows((r) => (page === 1 ? v.data.rows : [...r, ...v.data.rows])); }, [v.data, page]);
  const [q, setQ] = useState(filter.q);
  const [showF, setShowF] = useState(false);
  // bulk selection
  const [bulk, setBulk] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [exclude, setExclude] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState(false);
  const people = useView(admin ? "people" : null);

  const set = (k: string, val: string) => {
    const u = new URLSearchParams(sp?.toString());
    if (val) u.set(k, val); else u.delete(k);
    router.push(`${path}?${u}`);
  };
  const total = v.data?.total ?? 0;
  const count = allMatching ? total - exclude.size : sel.size;
  const toggle = (id: string) => {
    if (allMatching) { const e = new Set(exclude); if (e.has(id)) e.delete(id); else e.add(id); setExclude(e); }
    else { const s = new Set(sel); if (s.has(id)) s.delete(id); else s.add(id); setSel(s); }
  };
  const isSel = (id: string) => (allMatching ? !exclude.has(id) : sel.has(id));

  return (
    <>
      <form className="ca-search" onSubmit={(e) => { e.preventDefault(); set("q", q.trim()); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, mobile, lead no." />
        <button className="ca-btn l" type="button" onClick={() => setShowF(true)}>Filters</button>
      </form>
      <Chips items={admin ? ADMIN_VIEWS : EXEC_VIEWS} value={filter.view} onChange={(k) => set("view", k === "all" ? "" : k)} />
      <div className="ca-row" style={{ margin: "6px 0" }}>
        {filter.x && <Tag tone="orange">{X_LABEL[filter.x] ?? filter.x} <button style={{ border: 0, background: "none", color: "inherit" }} onClick={() => set("x", "")}>✕</button></Tag>}
        {filter.stage && <Tag>{filter.stage} <button style={{ border: 0, background: "none" }} onClick={() => set("stage", "")}>✕</button></Tag>}
        {filter.quality && <Tag>{filter.quality} <button style={{ border: 0, background: "none" }} onClick={() => set("quality", "")}>✕</button></Tag>}
        {filter.owner && <Tag>owner filter <button style={{ border: 0, background: "none" }} onClick={() => set("owner", "")}>✕</button></Tag>}
        {filter.q && <Tag>“{filter.q}” <button style={{ border: 0, background: "none" }} onClick={() => { setQ(""); set("q", ""); }}>✕</button></Tag>}
        <span className="ca-small" style={{ marginLeft: "auto" }}>{v.data ? `${total.toLocaleString("en-IN")} leads` : ""}</span>
        {admin && <button className={`ca-btn sm ${bulk ? "o" : "l"}`} onClick={() => { setBulk(!bulk); setSel(new Set()); setAllMatching(false); setExclude(new Set()); }}>{bulk ? "Cancel select" : "Select"}</button>}
      </div>
      {bulk && (
        <div className="ca-card ca-row sp" style={{ position: "sticky", top: 64, zIndex: 5 }}>
          <div><b>{count.toLocaleString("en-IN")}</b> selected{allMatching && exclude.size ? ` (${exclude.size} excluded)` : ""}</div>
          <div className="ca-row">
            {!allMatching ? <button className="ca-btn l sm" onClick={() => { setAllMatching(true); setExclude(new Set()); }}>Select all {total.toLocaleString("en-IN")} matching</button>
              : <button className="ca-btn l sm" onClick={() => { setAllMatching(false); setSel(new Set()); }}>Clear</button>}
            <button className="ca-btn o sm" disabled={!count} onClick={() => setSheet(true)}>Assign / move…</button>
          </div>
        </div>
      )}
      {!v.data && page === 1 ? <Loading err={v.err} reload={v.reload} /> : rows.length === 0 ? <Empty>No leads here.</Empty> : (
        <div className="ca-list">
          {rows.map((l) => (
            <div key={l.id} className={`ca-item ${bulk && isSel(l.id) ? "sel" : ""}`} onClick={bulk ? () => toggle(l.id) : undefined}>
              <Link href={bulk ? "#" : `/crm/lead/${l.id}/`} onClick={(e) => bulk && e.preventDefault()} style={{ display: "block" }}>
                <div className="t">
                  <span>{bulk && <input type="checkbox" readOnly checked={isSel(l.id)} style={{ width: 18, minHeight: 18, height: 18, marginRight: 6, verticalAlign: "middle" }} />}{l.company || l.name}</span>
                  <Tag tone={STAGE_TONE[l.stage]}>{l.stageLabel}</Tag>
                </div>
                <div className="s">
                  <span>#VS-{l.no}</span>{l.quality && <Tag tone={QUALITY_TONE[l.quality]}>{l.quality}</Tag>}
                  <span>Msg {l.msgs}/5 · Call {l.calls}/5</span>
                  {l.unread > 0 && <Tag tone="red">{l.unread} unread</Tag>}
                  {l.untouched && <Tag tone="orange">Untouched</Tag>}
                  {l.next && <Tag tone={l.overdue ? "red" : "blue"}>FU {until(l.next)}</Tag>}
                  {admin && <span>👤 {l.owner ?? "Unassigned"}</span>}
                  <span>{l.source}</span>
                </div>
                {l.lastNote && <div className="ca-small" style={{ marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.lastNote}</div>}
              </Link>
              {!bulk && l.mobile && (
                <div className="ca-acts">
                  <a className="ca-btn g sm" href={l.tel} onClick={() => post({ op: "dial", id: l.id }).catch(() => null)}><Phone size={14} /> Call</a>
                  <Link className="ca-btn sm" style={{ background: "#128c4a" }} href={`/crm/lead/${l.id}/`}><MessageCircle size={14} /> WhatsApp</Link>
                </div>
              )}
            </div>
          ))}
          {v.data && v.data.page < v.data.pages && <button className="ca-btn l full" disabled={v.loading} onClick={() => setPage(page + 1)}>{v.loading ? "Loading…" : `Load more (${(total - rows.length).toLocaleString("en-IN")} left)`}</button>}
        </div>
      )}
      {showF && <FilterSheet filter={filter} people={people.data} admin={admin} onClose={() => setShowF(false)} onApply={(f) => { const u = new URLSearchParams(sp?.toString()); for (const [k, val] of Object.entries(f)) { if (val) u.set(k, val); else u.delete(k); } setShowF(false); router.push(`${path}?${u}`); }} />}
      {sheet && <BulkSheet people={people.data ?? []} count={count} spec={allMatching ? { filter, exclude: [...exclude] } : { ids: [...sel] }} onClose={() => setSheet(false)} onDone={() => { setSheet(false); setBulk(false); setSel(new Set()); setAllMatching(false); setPage(1); void v.reload(); }} />}
      {admin && <BulkJobs />}
    </>
  );
}

function FilterSheet({ filter, people, admin, onClose, onApply }: { filter: any; people: any[] | null; admin: boolean; onClose: () => void; onApply: (f: Record<string, string>) => void }) {
  const [f, setF] = useState({ stage: filter.stage, quality: filter.quality, source: filter.source, owner: filter.owner, campaign: filter.campaign, sort: filter.sort, x: filter.x });
  return (
    <Sheet title="Filters" onClose={onClose}>
      <label className="f">Stage</label><select value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })}>{STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
      <label className="f">Tag</label><select value={f.quality} onChange={(e) => setF({ ...f, quality: e.target.value })}><option value="">Any</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cold">Cold</option></select>
      <label className="f">Quick filter</label><select value={f.x} onChange={(e) => setF({ ...f, x: e.target.value })}><option value="">None</option>{Object.entries(X_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      {admin && people && (<><label className="f">Salesperson</label><select value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">Anyone</option><option value="none">Unassigned</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></>)}
      <label className="f">Source</label><input value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="e.g. meta_form, website" />
      <label className="f">Campaign</label><input value={f.campaign} onChange={(e) => setF({ ...f, campaign: e.target.value })} />
      <label className="f">Sort</label><select value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value })}><option value="">Newest first</option><option value="score">Best score first</option><option value="followup">Follow-up time</option></select>
      <div className="ca-row" style={{ marginTop: 12 }}>
        <button className="ca-btn l" onClick={() => onApply({ stage: "", quality: "", source: "", owner: "", campaign: "", sort: "", x: "" })}>Clear all</button>
        <button className="ca-btn o" style={{ flex: 1 }} onClick={() => onApply(f)}>Apply</button>
      </div>
    </Sheet>
  );
}

const MODES = [
  { key: "equal", label: "Equal (round robin)" }, { key: "workload", label: "By workload (fewest open leads get more)" },
  { key: "one", label: "All to one person" }, { key: "custom", label: "Custom numbers" }, { key: "unassign", label: "Unassign" }, { key: "stage", label: "Move to a stage" },
] as const;

function BulkSheet({ people, count, spec, onClose, onDone }: { people: any[]; count: number; spec: any; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<string>("equal");
  const [to, setTo] = useState<string[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [stage, setStage] = useState(""); const [lostReason, setLostReason] = useState(""); const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<any>(null);
  const [job, setJob] = useState<any>(null);
  const { busy, run } = useAct();
  const toast = useToast();
  const body = useMemo(() => ({ ...spec, kind: mode === "stage" ? "stage" : "assign", mode: mode === "stage" ? undefined : mode, to, counts: mode === "custom" ? counts : undefined, stage: stage || undefined, lostReason: lostReason || undefined, reason: reason || undefined }), [spec, mode, to, counts, stage, lostReason, reason]);
  useEffect(() => setPreview(null), [body]);
  const sum = Object.values(counts).reduce((x, y) => x + (Number(y) || 0), 0);

  // drive the job from this screen (the server also keeps it moving every minute if the screen is closed)
  useEffect(() => {
    if (!job || job.status === "done") return;
    let stop = false;
    (async () => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 400));
        try {
          const r = await post({ op: "bulk_step", id: job.id });
          const s = await get("bulk_job", { id: job.id });
          setJob(s);
          if (s.status === "done" || r?.status === "done") { toast(`Done: ${s.changed.toLocaleString("en-IN")} changed${s.failed ? `, ${s.failed} failed` : ""}`); break; }
        } catch (e) { toast(`${(e as Error).message} — it will continue in the background`); break; }
      }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);

  if (job) {
    const pct = job.total ? Math.round((100 * job.done) / job.total) : 0;
    return (
      <Sheet title={job.status === "done" ? "Done" : "Working…"} onClose={job.status === "done" ? onDone : onClose}>
        <div className="ca-bar"><i style={{ width: `${pct}%` }} /></div>
        <p>{job.done.toLocaleString("en-IN")} of {job.total.toLocaleString("en-IN")} processed · {job.changed.toLocaleString("en-IN")} changed · {job.failed} failed</p>
        {job.status === "done" ? (
          <div className="ca-row">
            {job.failed > 0 && <button className="ca-btn l" disabled={busy} onClick={() => run(async () => { const r = await post({ op: "bulk_retry", id: job.id }); setJob({ id: r.id, total: r.total, done: 0, changed: 0, failed: 0, status: "running" }); }, "Retrying failed leads")}>Retry {job.failed} failed</button>}
            <button className="ca-btn o" style={{ flex: 1 }} onClick={onDone}>Close</button>
          </div>
        ) : <p className="ca-small">You can close this screen — the server keeps going. Every change is recorded in each lead&apos;s ownership history.</p>}
      </Sheet>
    );
  }
  return (
    <Sheet title={`Bulk action — ${count.toLocaleString("en-IN")} leads`} onClose={onClose}>
      <div className="ca-opts">{MODES.map((m) => <button key={m.key} className={`ca-opt ${mode === m.key ? "on" : ""}`} onClick={() => setMode(m.key)}>{m.label}</button>)}</div>
      {mode === "stage" ? (<>
        <label className="f">Stage</label>
        <select value={stage} onChange={(e) => setStage(e.target.value)}><option value="">Pick…</option>{STAGES.filter((s) => s.key && s.key !== "converted").map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
        {stage === "closed" && (<><label className="f">Close reason</label><select value={lostReason} onChange={(e) => setLostReason(e.target.value)}><option value="">Pick…</option><option value="junk">Junk</option><option value="not_interested">Not interested</option><option value="invalid">Invalid number</option><option value="duplicate">Duplicate</option><option value="other">Other</option></select></>)}
      </>) : mode !== "unassign" && (<>
        <label className="f">{mode === "one" ? "Assign to" : "Share between"}</label>
        <div className="ca-list">
          {people.map((p) => {
            const on = to.includes(p.id);
            return (
              <div key={p.id} className={`ca-opt ${on ? "on" : ""}`} style={{ display: "flex", alignItems: "center", gap: 8 }} onClick={() => setTo(mode === "one" ? [p.id] : on ? to.filter((x) => x !== p.id) : [...to, p.id])}>
                <span style={{ flex: 1 }}>{on ? "☑" : "☐"} {p.name} <span className="ca-small">· {p.openLeads} open</span></span>
                {mode === "custom" && on && <input type="number" min={0} value={counts[p.id] ?? ""} onClick={(e) => e.stopPropagation()} onChange={(e) => setCounts({ ...counts, [p.id]: Number(e.target.value) })} style={{ width: 90 }} />}
              </div>
            );
          })}
        </div>
        {mode === "custom" && <p className={`ca-small ${sum !== count ? "ca-err" : ""}`}>Total {sum} of {count}</p>}
      </>)}
      <label className="f">Reason (saved in history)</label><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Redistribution after Rahul's leave" />
      {preview && (
        <div className="ca-card" style={{ marginTop: 10 }}>
          <b>Preview</b> — {preview.total.toLocaleString("en-IN")} leads{preview.alreadyAssigned ? ` (${preview.alreadyAssigned.toLocaleString("en-IN")} already assigned will be moved)` : ""}
          {preview.plan?.map((x: any) => <div key={x.userId ?? "none"} className="ca-row sp"><span>{x.name}</span><b>{x.count.toLocaleString("en-IN")}</b></div>)}
        </div>
      )}
      <div className="ca-row" style={{ marginTop: 12 }}>
        <button className="ca-btn l" disabled={busy} onClick={() => run(async () => setPreview(await post({ op: "bulk_preview", spec: body })))}>Preview</button>
        <button className="ca-btn o" style={{ flex: 1 }} disabled={busy || !preview} onClick={() => run(async () => { const r = await post({ op: "bulk_start", spec: body }); setJob({ id: r.id, total: r.total, done: 0, changed: 0, failed: 0, status: "running" }); })}>Confirm & start</button>
      </div>
      {!preview && <p className="ca-small">Preview first to see exactly who gets how many.</p>}
    </Sheet>
  );
}

function BulkJobs() {
  const v = useView("bulk_jobs", {}, 15_000);
  if (!v.data?.length) return null;
  return (
    <>
      <div className="ca-sec">Recent bulk actions</div>
      <div className="ca-list">
        {v.data.slice(0, 5).map((j: any) => (
          <div key={j.id} className="ca-item">
            <div className="t"><span>{j.kind === "stage" ? "Stage change" : "Assignment"} · {Number(j.total).toLocaleString("en-IN")} leads</span><Tag tone={j.status === "done" ? "green" : "orange"}>{j.status}</Tag></div>
            <div className="s">{fmtT(j.createdAt)} · by {j.by} · {Number(j.changed).toLocaleString("en-IN")} changed · {j.failed} failed</div>
          </div>
        ))}
      </div>
    </>
  );
}
