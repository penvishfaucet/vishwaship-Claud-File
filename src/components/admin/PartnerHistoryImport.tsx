"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Res = { rows: number; usable: number; saved: number; skipped: Record<string, number>; columns: Record<string, string | null>; sample: Array<{ awb: string; pincode: string; courier: string; outcome: string; cod: boolean }> };
type Count = { provider: string; n: number; delivered: number; rto: number };
const NAMES: Record<string, string> = { shipmozo: "Shipmozo", shiprocket: "Shiprocket", velocity: "Velocity", shypfy: "Shypfy", other: "Other" };
const COL: Record<string, string> = { awb: "AWB", pincode: "Delivery PIN", mobile: "Buyer mobile", payment: "Payment (COD)", status: "Status", courier: "Courier", date: "Date" };

/** Admin → Courier Integrations: delivery history from the courier partners' panels (feeds the risk ratio at booking). */
export function PartnerHistoryImport({ counts, last, canWrite }: { counts: Count[]; last: { at: string; ok: boolean; message: string } | null; canWrite: boolean }) {
  const router = useRouter();
  const [provider, setProvider] = useState("shipmozo");
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [res, setRes] = useState<Res | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  async function send(op: "check" | "save" | "sync") {
    setBusy(true); setMsg("");
    const r = await fetch("/api/admin/risk-history", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(op === "sync" ? { op } : { op, provider, file: file?.b64 }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg(j.error?.message ?? "Failed"); setRes(null); return; }
    if (op === "sync") { setMsg(j.message ?? "Done"); router.refresh(); return; }
    setRes(j);
    if (op === "save") { setMsg(`${j.saved} shipments saved`); router.refresh(); }
  }
  async function pick(f: File | undefined) {
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    setFile({ name: f.name, b64: btoa(bin) }); setRes(null); setMsg("");
  }

  return (
    <section className="card mt16">
      <h2 className="h3" style={{ marginTop: 0 }}>Delivery history from courier partners (risk ratio)</h2>
      <p className="small muted" style={{ margin: "0 0 8px" }}>
        Customers see, at booking, each courier&apos;s delivery / pickup / RTO % on the buyer&apos;s PIN and the buyer&apos;s COD risk. Besides shipments booked through Vishwaship, add our accounts&apos; past shipments from each partner&apos;s panel: download the shipments / orders report (with AWB, customer PIN code, phone, payment mode, status, courier) and upload it here as is (CSV or Excel). Partners share only our own accounts&apos; shipments, never other sellers&apos;. Shiprocket is also read automatically once a day from its order list. Buyer mobiles are kept only as a code; customers never see partner names.
      </p>
      {counts.length > 0 && <p className="small" style={{ margin: "0 0 8px" }}>Saved: {counts.map((c) => `${NAMES[c.provider] ?? c.provider} ${c.n} (${c.delivered} delivered, ${c.rto} RTO)`).join(" · ")}</p>}
      {last && <p className="tiny muted" style={{ margin: "0 0 8px" }}>Shiprocket order list, last read {new Date(last.at).toLocaleString("en-IN")}: {last.ok ? "" : "failed — "}{last.message}</p>}
      {canWrite && (
        <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
          <select className="input" style={{ width: "auto" }} value={provider} onChange={(e) => { setProvider(e.target.value); setRes(null); }} aria-label="Courier partner">
            {Object.entries(NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => pick(e.target.files?.[0])} />
          <button type="button" className="btn btn-sm btn-outline" disabled={busy || !file} onClick={() => send("check")}>Check file</button>
          {res && res.usable > 0 && <button type="button" className="btn btn-sm btn-navy" disabled={busy} onClick={() => send("save")}>Save {res.usable} shipments</button>}
          <button type="button" className="btn btn-sm btn-soft" disabled={busy} onClick={() => send("sync")}>Read Shiprocket now</button>
          {msg && <span className="tiny" role="status">{msg}</span>}
        </div>
      )}
      {res && (
        <div className="small mt8">
          <p style={{ margin: "0 0 4px" }}><b>{res.usable}</b> of {res.rows} rows usable{Object.keys(res.skipped).length ? ` · skipped: ${Object.entries(res.skipped).map(([k, v]) => `${v} ${k}`).join(", ")}` : ""}.</p>
          <p className="tiny muted" style={{ margin: "0 0 4px" }}>Columns used: {Object.entries(res.columns).map(([k, v]) => `${COL[k] ?? k} = ${v ?? "not found"}`).join(" · ")}</p>
          {res.sample.length > 0 && <div className="tbl-wrap"><table className="tbl"><thead><tr><th>AWB</th><th>PIN</th><th>Courier</th><th>Result</th><th>COD</th></tr></thead>
            <tbody>{res.sample.map((r) => <tr key={r.awb}><td className="mono tiny">{r.awb}</td><td>{r.pincode}</td><td>{r.courier}</td><td>{r.outcome}</td><td>{r.cod ? "Yes" : "No"}</td></tr>)}</tbody></table></div>}
        </div>
      )}
    </section>
  );
}
