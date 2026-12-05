"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Upload } from "lucide-react";
import { formatINR } from "@/lib/money";

type Row = { line: number; awb: string; amountPaise: number; utr: string | null; remittedOn: string | null; status: string; expectedPaise: number | null; orgName: string | null; orderNumber: string | null; message?: string };
type Res = { rows: Row[]; matched: number; flagged: number; totalPaise: number; skipped?: number; fileRows: number; fileTotalPaise: number };

const LABEL: Record<string, string> = { matched: "Received in full", accepted: "Accepted earlier", short: "Courier paid less", excess: "Courier paid more", unknown_awb: "AWB not found", not_cod: "Not a COD order", invalid: "Skipped" };
const COURIERS: Array<[string, string]> = [["delhivery", "Delhivery"], ["shipmozo", "Shipmozo"], ["velocity", "Velocity"], ["other", "Other"]];

/**
 * Admin → COD Remittance → "Upload courier COD file" (owner 2026-12-05): the ONLY way COD counts as received.
 * Pick the courier, choose its COD remittance file (.xlsx / .csv as downloaded from Delhivery, Shipmozo, Velocity …),
 * Preview shows the whole file's total next to what matched our orders, then Record.
 */
export function CodReceiptImport({ disabled }: { disabled?: boolean }) {
  const [courier, setCourier] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [res, setRes] = useState<Res | null>(null);
  const [done, setDone] = useState(false);
  const router = useRouter();

  async function send(commit: boolean) {
    if (!courier) { setMsg({ ok: false, text: "Choose the courier first" }); return; }
    if (!file) { setMsg({ ok: false, text: "Choose the courier's COD file" }); return; }
    setBusy(true); setMsg(null);
    const fd = new FormData();
    fd.set("file", file); fd.set("courier", courier); fd.set("commit", String(commit));
    const r = await fetch("/api/admin/cod/receipts", { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: j.error?.message ?? "Upload failed" }); return; }
    setRes(j); setDone(commit);
    if (commit) {
      setMsg({ ok: true, text: `Saved: file of ${formatINR(j.fileTotalPaise)} · ${formatINR(j.totalPaise)} recorded as received for our orders` });
      setFile(null);
      router.refresh();
    }
  }
  const reset = () => { setRes(null); setDone(false); setMsg(null); };
  const ours = res ? res.rows.filter((r) => r.status !== "invalid") : [];
  const ok = ours.filter((r) => r.status === "matched" || r.status === "accepted");
  const check = ours.filter((r) => r.status === "short" || r.status === "excess" || r.status === "not_cod");
  const skipped = res ? res.rows.filter((r) => r.status === "invalid") : [];
  const sum = (rs: Row[]) => rs.reduce((t, r) => t + (Number.isFinite(r.amountPaise) ? r.amountPaise : 0), 0);

  return (
    <div>
      <div className="row wrap" style={{ gap: 10, alignItems: "flex-end" }}>
        <div className="field" style={{ minWidth: 160 }}>
          <label htmlFor="cod-courier">Courier</label>
          <select id="cod-courier" className="select" value={courier} disabled={disabled} onChange={(e) => { setCourier(e.target.value); reset(); }}>
            <option value="">Choose…</option>
            {COURIERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="field" style={{ flex: 1, minWidth: 220 }}>
          <label htmlFor="cod-file">COD remittance file (.xlsx / .csv)</label>
          <input id="cod-file" type="file" disabled={disabled} accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => { setFile(e.target.files?.[0] ?? null); reset(); }} />
        </div>
        <button type="button" className="btn btn-sm btn-outline" disabled={disabled || busy || !file || !courier} onClick={() => send(false)}><Upload size={14} /> {busy && !res ? "Reading…" : "Check file"}</button>
      </div>
      <p className="tiny muted" style={{ margin: "6px 0 0" }}>The file needs an <b>AWB / Waybill / LR</b> column and a <b>COD amount</b> column; UTR and remittance date are read when present. Only AWBs of our portal not recorded before are counted.</p>
      {msg && <p className={`small ${msg.ok ? "t-credit" : "t-debit"} b`} role="status" style={{ margin: "8px 0 0" }}>{msg.text}</p>}

      {res && (
        <>
          <div className="cu-sum mt12">
            <div><span>File total</span><b>{formatINR(res.fileTotalPaise)}</b><small>{res.fileRows} AWB row{res.fileRows === 1 ? "" : "s"} in the file</small></div>
            <div className="cu-ok"><span>Received for our orders</span><b>{formatINR(sum(ok))}</b><small>{ok.length} order{ok.length === 1 ? "" : "s"} — go into the payout calendar</small></div>
            <div className={check.length ? "cu-warn" : ""}><span>To check</span><b>{formatINR(sum(check))}</b><small>{check.length} — amount differs from the order</small></div>
            <div className="cu-muted"><span>Not counted</span><b>{formatINR(sum(skipped))}</b><small>{skipped.length} — not in the portal or already recorded</small></div>
          </div>
          {!done && (
            <div className="row wrap mt12" style={{ gap: 8, alignItems: "center" }}>
              <button type="button" className="btn btn-navy" disabled={busy} onClick={() => send(true)}>
                {ours.length ? `Save upload · ${formatINR(sum(ours))} for ${ours.length} order${ours.length === 1 ? "" : "s"}` : "Save upload (nothing new for our orders)"}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={reset}>Cancel</button>
            </div>
          )}
          <details className="mt8">
            <summary className="link-navy small" style={{ cursor: "pointer" }}>Every row of the file ({res.rows.length})</summary>
            <div className="tbl-wrap mt8" style={{ maxHeight: 380, overflow: "auto" }}><table className="tbl">
              <thead><tr><th>Row</th><th>AWB</th><th>Customer / order</th><th className="num">Order COD</th><th className="num">Courier paid</th><th>UTR</th><th>Result</th></tr></thead>
              <tbody>{res.rows.map((r) => (
                <tr key={`${r.line}-${r.awb}`}><td className="tiny">{r.line}</td><td className="mono tiny">{r.awb}</td><td className="small">{r.orgName ?? "—"}<div className="tiny muted">{r.orderNumber}</div></td>
                  <td className="num small">{r.expectedPaise != null ? formatINR(r.expectedPaise) : "—"}</td><td className="num small b">{Number.isFinite(r.amountPaise) ? formatINR(r.amountPaise) : "—"}</td>
                  <td className="mono tiny">{r.utr ?? "—"}</td>
                  <td className="tiny"><span className={`chip ${r.status === "matched" || r.status === "accepted" ? "c-active" : r.status === "invalid" ? "c-draft" : "c-pending"}`}>{LABEL[r.status] ?? r.status}</span>{r.message && <div className="muted">{r.message}</div>}</td></tr>
              ))}</tbody>
            </table></div>
          </details>
        </>
      )}
    </div>
  );
}
