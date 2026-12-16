"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import type { ImportPreview } from "@/server/crm2/import";
import { flowPost } from "./api";

const STATE: Record<string, [string, string]> = { new: ["New", "green"], exists: ["Already in CRM", "grey"], repeat: ["Repeated in file", "grey"], error: ["Error", "red"] };
/** Excel / CSV import: check first, save after. People already in the CRM are never added twice. */
export function ImportScreen() {
  const ref = useRef<HTMLInputElement>(null);
  const [p, setP] = useState<ImportPreview | null>(null), [campaign, setCampaign] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState(""), [done, setDone] = useState<{ made: number; existing: number; skipped: number } | null>(null);
  const send = async (save: boolean) => {
    const file = ref.current?.files?.[0];
    if (!file) { setErr("Choose a file"); return; }
    const f = new FormData();
    f.set("file", file); f.set("campaign", campaign); if (save) f.set("save", "1");
    setBusy(true); setErr("");
    try { if (save) { setDone(await flowPost(f)); setP(null); } else { setDone(null); setP(await flowPost<ImportPreview>(f)); } } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="ca c2">
      <h2 className="c2-h">Import leads</h2>
      <section className="c2-card"><p>Excel (.xlsx) or CSV, up to 2,000 leads. The first row needs headings such as <b>Name, Mobile, Company, City, Monthly orders, Note</b>.</p>
        <label className="c2-lab" htmlFor="im-f">File</label><input id="im-f" ref={ref} type="file" accept=".xlsx,.csv" onChange={() => { setDone(null); setP(null); if (ref.current?.files?.length) void send(false); }} />
        <label className="c2-lab" htmlFor="im-c">List name (optional)</label><input id="im-c" value={campaign} maxLength={100} placeholder="e.g. Delhi trade fair" onChange={(e) => setCampaign(e.target.value)} />
        {busy && <p className="c2-mut">Please wait, checking every row…</p>}{err && <p className="c2-err" role="alert">{err}</p>}
        {done && <p className="c2-note">{done.made} new leads added. {done.skipped + done.existing} rows were not added. <Link className="c2-link" href="/admin/sales360/leads/?list=unassigned">Assign them now</Link></p>}</section>
      {p && <section className="c2-card"><div className="c2-pills">{Object.entries(p.counts).map(([k, n]) => <span key={k} className={`c2-pill ${STATE[k][1]}`}>{STATE[k][0]}: {n}</span>)}</div>
        <button type="button" className="c2-btn o full big" disabled={busy || !p.counts.new} onClick={() => void send(true)}>{busy ? "Saving…" : `Add ${p.counts.new} new leads`}</button>
        <div className="c2-scroll"><table className="s3-tbl"><thead><tr><th>Line</th><th>Name</th><th>Mobile</th><th>Company</th><th>City</th><th>Result</th></tr></thead><tbody>{p.rows.slice(0, 300).map((r) => <tr key={r.line}><td>{r.line}</td><td>{r.name}</td><td>{r.mobile || r.email}</td><td>{r.company}</td><td>{r.city}</td><td><span className={`c2-pill ${STATE[r.state][1]}`}>{STATE[r.state][0]}</span> {r.info}</td></tr>)}</tbody></table></div>
        {p.rows.length > 300 && <p className="c2-mut">The first 300 rows are shown.</p>}</section>}
    </div>
  );
}
