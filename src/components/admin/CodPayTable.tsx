"use client";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Download, FileText, Send, Upload } from "lucide-react";
import { formatINR } from "@/lib/money";

export type PayRow = {
  id: string; ref: string; orgId: string; client: string; orders: number; grossPaise: number; feesPaise: number; duesPaise: number; netPaise: number;
  due: string; early: boolean; note: string | null; bank: { holderName: string; last4: string; ifsc: string } | null;
};

/**
 * Admin → COD Remittance → "Pay to customers": the payouts made for today (created automatically each morning).
 * 1. Tick customers (or all) → Download NEFT Excel → upload it to the bank for bulk transfer.
 * 2. Either type each UTR and press "Pay to customer", or upload the same NEFT file back with the UTR column filled.
 * Each payout marked paid sends the client the "remittance cleared" email with the Excel + PDF statement.
 */
export function CodPayTable({ rows, canPay }: { rows: PayRow[]; canPay: boolean }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [utr, setUtr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [batchRef, setBatchRef] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ rows: Array<{ id: string; client: string; netPaise: number; utr: string; ok: boolean; problem: string | null }>; ready: number; totalPaise: number } | null>(null);
  const [q, setQ] = useState("");

  const shown = useMemo(() => { const t = q.trim().toLowerCase(); return t ? rows.filter((r) => r.client.toLowerCase().includes(t) || r.ref.toLowerCase().includes(t)) : rows; }, [rows, q]);
  const picked = rows.filter((r) => sel.has(r.id));
  const pickedNet = picked.reduce((t, r) => t + r.netPaise, 0);
  const allOn = shown.length > 0 && shown.every((r) => sel.has(r.id));
  const toggleAll = () => setSel(allOn ? new Set([...sel].filter((id) => !shown.some((r) => r.id === id))) : new Set([...sel, ...shown.map((r) => r.id)]));
  const neftHref = `/api/admin/cod/bank-file?ids=${(picked.length ? picked : rows).map((r) => r.id).join(",")}`;

  async function op(body: Record<string, unknown>, key: string) {
    setBusy(key); setMsg(null);
    const r = await fetch("/api/admin/commercial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(null);
    setMsg({ ok: r.ok, text: r.ok ? j.message ?? "Done" : j.error?.message ?? "Failed" });
    if (r.ok) { setSel(new Set()); router.refresh(); }
  }
  const payOne = (p: PayRow) => {
    const ref = (utr[p.id] ?? "").trim();
    if (ref.length < 6) { setMsg({ ok: false, text: `Type the bank UTR for ${p.client} first` }); return; }
    if (!confirm(`Pay to customer: ${p.client}\n${formatINR(p.netPaise)} · UTR ${ref}\n\nMark this payout paid and email the customer the remittance statement?`)) return;
    void op({ op: "remittance_paid", id: p.id, reference: ref }, p.id);
  };
  const payPicked = () => {
    const ref = batchRef.trim();
    if (!picked.length) { setMsg({ ok: false, text: "Tick the customers you have paid" }); return; }
    const nb = picked.filter((r) => !r.bank);
    if (nb.length) { setMsg({ ok: false, text: `${nb.map((r) => r.client).join(", ")}: no bank account — untick or add the bank account first` }); return; }
    if (ref.length < 6) { setMsg({ ok: false, text: "Type the bank batch reference / UTR" }); return; }
    if (!confirm(`Pay to customer: ${picked.length} customer(s), ${formatINR(pickedNet)} in total, batch ref ${ref}.\n\nOnly do this after the bank transfer is done. Mark them paid and email each customer?`)) return;
    void op({ op: "cod_paid_all", ids: picked.map((r) => r.id), reference: ref }, "batch");
  };
  async function upload(commit: boolean) {
    if (!file) return;
    setBusy(commit ? "upload" : "preview"); setMsg(null);
    const fd = new FormData(); fd.set("file", file); fd.set("commit", String(commit));
    const r = await fetch("/api/admin/cod/utr-upload", { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    setBusy(null);
    if (!r.ok) { setMsg({ ok: false, text: j.error?.message ?? "Could not read the file" }); return; }
    if (!commit) { setPreview(j); return; }
    setPreview(null); setFile(null);
    setMsg({ ok: true, text: `${j.paid} customer${j.paid === 1 ? "" : "s"} marked paid · ${formatINR(j.totalPaise)} · remittance emails are being sent` });
    router.refresh();
  }

  if (!rows.length) return <p className="small muted" style={{ padding: 16 }}>Nothing to pay right now. Payouts are created automatically every morning for the COD the couriers have paid (Wednesday and Saturday, Early COD on its day).</p>;
  return (
    <div className="cp">
      <div className="cp-steps">
        <div className="cp-step"><b>1</b><div><span>Tick customers (or none = all) and download the NEFT file for your bank</span>
          <a className="btn btn-sm btn-navy" href={neftHref}><Download size={14} /> NEFT Excel · {picked.length || rows.length} · {formatINR(picked.length ? pickedNet : rows.reduce((t, r) => t + r.netPaise, 0))}</a></div></div>
        <div className="cp-step"><b>2</b><div><span>After the transfer: upload the same file with the UTR column filled</span>
          <span className="row wrap" style={{ gap: 6 }}><input type="file" accept=".xlsx,.csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); }} disabled={!canPay} />
            <button className="btn btn-sm btn-outline" disabled={!file || !canPay || !!busy} onClick={() => upload(false)}><Upload size={14} /> {busy === "preview" ? "Reading…" : "Check file"}</button></span></div></div>
        <div className="cp-step"><b>3</b><div><span>Or pay one by one: type the UTR on a row and press <b>Pay to customer</b></span>
          <span className="row wrap" style={{ gap: 6 }}><input className="input" style={{ maxWidth: 200 }} placeholder="Batch ref / UTR for ticked" value={batchRef} onChange={(e) => setBatchRef(e.target.value)} disabled={!canPay} />
            <button className="btn btn-sm btn-orange" disabled={!canPay || !picked.length || !!busy} onClick={payPicked}><Send size={14} /> Pay to customer · {picked.length}</button></span></div></div>
      </div>

      {preview && (
        <div className="card mb12" style={{ padding: 12 }}>
          <p className="small" style={{ margin: "0 0 8px" }}><b>{preview.ready}</b> payout{preview.ready === 1 ? "" : "s"} ready to mark paid · {formatINR(preview.totalPaise)}{preview.rows.length > preview.ready ? ` · ${preview.rows.length - preview.ready} skipped` : ""}</p>
          {preview.rows.some((r) => !r.ok) && <ul className="tiny" style={{ margin: "0 0 8px", paddingLeft: 18 }}>{preview.rows.filter((r) => !r.ok).slice(0, 30).map((r) => <li key={r.id}>{r.client || r.id}: <span className="t-debit">{r.problem}</span></li>)}</ul>}
          <button className="btn btn-sm btn-orange" disabled={!preview.ready || !!busy} onClick={() => { if (confirm(`Pay to customer: mark ${preview.ready} payouts paid (${formatINR(preview.totalPaise)}) with the UTRs from the file and email each customer?`)) void upload(true); }}>{busy === "upload" ? "Saving…" : `Pay to customer · ${preview.ready}`}</button>
          <button className="btn btn-sm btn-outline" style={{ marginLeft: 6 }} onClick={() => { setPreview(null); setFile(null); }}>Cancel</button>
        </div>
      )}
      {msg && <p className={`small ${msg.ok ? "t-ok" : "t-bad"}`} role={msg.ok ? "status" : "alert"} style={{ margin: "0 0 8px" }}>{msg.text}</p>}

      <div className="row between wrap" style={{ gap: 8, margin: "0 0 8px" }}>
        <input className="input" style={{ maxWidth: 280 }} placeholder="Search customer or payout ref" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search payouts" />
        <span className="small muted">{picked.length ? `${picked.length} ticked · ${formatINR(pickedNet)}` : `${rows.length} customers to pay · ${formatINR(rows.reduce((t, r) => t + r.netPaise, 0))}`}</span>
      </div>
      <div className="tbl-wrap"><table className="tbl cp-tbl">
        <thead><tr>
          <th><input type="checkbox" checked={allOn} onChange={toggleAll} aria-label="Tick all" /></th>
          <th>Customer</th><th className="num">Orders</th><th className="num">COD</th><th className="num">Fees</th><th className="num">Wallet dues</th><th className="num">Pay</th><th>Bank</th><th>Statement</th><th>UTR</th><th></th>
        </tr></thead>
        <tbody>{shown.slice(0, 1000).map((p) => (
          <tr key={p.id} className={sel.has(p.id) ? "row-on" : ""}>
            <td><input type="checkbox" checked={sel.has(p.id)} onChange={() => { const n = new Set(sel); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); setSel(n); }} aria-label={`Tick ${p.client}`} /></td>
            <td className="small"><b>{p.client}</b>{p.early && <span className="chip c-pending" style={{ marginLeft: 6 }}>Early COD</span>}<div className="tiny muted mono">Ref {p.ref} · due {p.due}</div></td>
            <td className="num">{p.orders}</td>
            <td className="num">{formatINR(p.grossPaise)}</td>
            <td className="num" title={p.note ?? ""}>{p.feesPaise ? `− ${formatINR(p.feesPaise)}` : "—"}</td>
            <td className="num">{p.duesPaise ? `− ${formatINR(p.duesPaise)}` : "—"}</td>
            <td className="num b">{formatINR(p.netPaise)}</td>
            <td className="small">{p.bank ? <>{p.bank.holderName}<div className="tiny muted mono">••••{p.bank.last4} · {p.bank.ifsc}</div></> : <span className="t-debit tiny">No bank account</span>}</td>
            <td className="small" style={{ whiteSpace: "nowrap" }}><a className="link-navy" href={`/api/admin/cod/payouts/${p.id}/orders?format=xlsx`}><Download size={12} /> Excel</a> · <a className="link-navy" href={`/api/admin/cod/payouts/${p.id}/orders?format=pdf`}><FileText size={12} /> PDF</a></td>
            {p.bank ? <>
              <td><input className="input" style={{ minWidth: 150 }} placeholder="Bank UTR" value={utr[p.id] ?? ""} onChange={(e) => setUtr({ ...utr, [p.id]: e.target.value })} disabled={!canPay} aria-label={`UTR for ${p.client}`} /></td>
              <td><button className="btn btn-sm btn-orange" disabled={!canPay || !!busy} onClick={() => payOne(p)}>{busy === p.id ? "Saving…" : "Pay to customer"}</button></td>
            </> : <td colSpan={2} className="small t-debit b">Add the bank account first (red box above)</td>}
          </tr>
        ))}</tbody>
      </table></div>
      {shown.length > 1000 && <p className="tiny muted">Showing the first 1,000. Use the NEFT file and UTR upload for all {shown.length}.</p>}
    </div>
  );
}
