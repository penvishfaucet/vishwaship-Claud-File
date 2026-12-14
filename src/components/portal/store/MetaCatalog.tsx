"use client";
import { Copy, Download, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Msg, api } from "./ui";

type Overview = {
  settings: { catalogId: string; tokenHint: string | null; useConnection: boolean; autoSync: boolean; check: { ok: boolean; message: string; at: string; name?: string; count?: number } | null; lastSyncAt: string | null; lastSyncMessage: string | null } | null;
  counts: { synced: number; failed: number; pending: number; deleted: number };
  runs: Array<{ id: string; kind: string; status: string; total: number; ok: number; failed: number; message: string | null; startedAt: string; finishedAt: string | null }>;
  failed: Array<{ retailerId: string; productId: string | null; lastError: string | null; updatedAt: string }>;
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

/**
 * Marketing → Facebook & Instagram catalogue. Two ways, both platform-wide: the feed URL (Meta pulls it on a schedule,
 * no token needed) or direct sync (Vishwaship pushes changes within minutes; needs a catalogue ID and a token).
 * Tokens are stored encrypted and never shown again; only the last 4 characters are displayed.
 */
export function MetaCatalogCard({ initial, feedUrl, live, connected, itemCount }: { initial: Overview; feedUrl: string; live: boolean; connected: boolean; itemCount: number }) {
  const router = useRouter();
  const s = initial.settings;
  const [f, setF] = useState({ catalogId: s?.catalogId ?? "", token: "", useConnection: s?.useConnection ?? false, autoSync: s?.autoSync ?? true });
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [copied, setCopied] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy("save"); setMsg(null);
    const r = await api<{ ok: boolean; message: string }>("PUT", "/api/portal/store/meta-catalog", f);
    setBusy(null);
    if (!r.ok) { setMsg({ err: r.error }); return; }
    setMsg(r.data.ok ? { ok: r.data.message } : { err: r.data.message }); setF({ ...f, token: "" }); router.refresh();
  }
  async function act(action: "check" | "sync" | "disconnect", full = false) {
    if (action === "disconnect" && !confirm("Disconnect the catalogue? Products already in Meta stay there until you remove them in Commerce Manager.")) return;
    setBusy(action); setMsg(null);
    const r = await api<{ ok: boolean; message: string }>("POST", "/api/portal/store/meta-catalog", { action, full });
    setBusy(null);
    if (!r.ok) { setMsg({ err: r.error }); return; }
    setMsg(r.data.ok ? { ok: r.data.message } : { err: r.data.message }); router.refresh();
  }

  return (
    <div className="card" style={{ padding: 20, maxWidth: 860 }}>
      <div className="row between wrap" style={{ gap: 8 }}>
        <h3 style={{ margin: 0 }}>Facebook & Instagram product catalogue</h3>
        {s?.check?.ok ? <span className="chip c-active">Connected{typeof s.check.count === "number" ? ` · ${s.check.count} in Meta` : ""}</span> : s?.catalogId ? <span className="chip c-cancelled">Needs attention</span> : <span className="chip c-draft">Feed only</span>}
      </div>
      <p className="small muted">Your products and every variant (colour, size …) appear in Facebook & Instagram Shops and catalogue ads, with live price and stock. {itemCount} item{itemCount === 1 ? "" : "s"} ready.</p>

      <div className="field"><label htmlFor="feed">1. Data feed URL (easiest — paste it in Commerce Manager → Catalogue → Data sources → Data feed → Scheduled)</label>
        <div className="row" style={{ gap: 6 }}>
          <input id="feed" className="input mono" readOnly value={live ? feedUrl : "Publish your store to get the feed URL"} style={{ flex: 1, minWidth: 0 }} onFocus={(e) => e.target.select()} />
          <button type="button" className="btn btn-outline btn-sm" disabled={!live} onClick={() => { navigator.clipboard?.writeText(feedUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}><Copy size={13} /> {copied ? "Copied" : "Copy"}</button>
        </div>
        <span className="tiny muted">Choose “Hourly” or “Daily” in Meta. The feed never contains your cost price or any private data.</span>
      </div>

      <form onSubmit={save} style={{ marginTop: 14 }}>
        <b className="small">2. Direct sync (changes reach Meta within minutes)</b>
        <div className="grid2" style={{ marginTop: 6 }}>
          <div className="field"><label htmlFor="cid">Catalogue ID</label><input id="cid" className="input" inputMode="numeric" value={f.catalogId} onChange={(e) => setF({ ...f, catalogId: e.target.value.replace(/\D/g, "") })} placeholder="e.g. 1234567890123456" /></div>
          <div className="field"><label htmlFor="ctok">Access token {s?.tokenHint && <span className="tiny muted">(saved: ••••{s.tokenHint.slice(-4)})</span>}</label>
            <input id="ctok" className="input" type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value.trim() })} placeholder={s?.tokenHint ? "Leave blank to keep the saved token" : "System user token with catalog_management"} disabled={f.useConnection} /></div>
        </div>
        <div className="row wrap" style={{ gap: 14, marginTop: 4 }}>
          {connected && <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={f.useConnection} onChange={(e) => setF({ ...f, useConnection: e.target.checked })} /> Use my Facebook login (above) instead of a token</label>}
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={f.autoSync} onChange={(e) => setF({ ...f, autoSync: e.target.checked })} /> Sync changes automatically</label>
        </div>
        <p className="tiny muted">Never share your Facebook password with anyone — Vishwaship never asks for it. A token is created in Meta Business Settings → System users, with the catalogue assigned.</p>
        <div className="row wrap" style={{ gap: 8 }}>
          <button className="btn btn-orange btn-sm" disabled={!!busy}>{busy === "save" ? "Checking…" : "Save & check"}</button>
          {s?.catalogId && <>
            <button type="button" className="btn btn-outline btn-sm" disabled={!!busy || !s.check?.ok || !live} onClick={() => act("sync")}><RefreshCw size={13} /> {busy === "sync" ? "Syncing…" : "Sync now"}</button>
            <button type="button" className="btn btn-outline btn-sm" disabled={!!busy || !s.check?.ok || !live} onClick={() => act("sync", true)}>Full re-sync</button>
            <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => act("check")}>Test connection</button>
            <button type="button" className="link small" disabled={!!busy} onClick={() => act("disconnect")}>Disconnect</button>
          </>}
        </div>
      </form>
      <Msg m={msg} />
      {s?.check && !s.check.ok && <p className="small red" role="alert">{s.check.message}</p>}

      {(s?.catalogId || initial.runs.length > 0) && (
        <div style={{ marginTop: 14 }}>
          <div className="os-kpis">
            <div className="k"><span className="os-src">Synced</span><b>{initial.counts.synced}</b></div>
            <div className="k"><span className="os-src">Rejected by Meta</span><b className={initial.counts.failed ? "red" : ""}>{initial.counts.failed}</b></div>
            <div className="k"><span className="os-src">Waiting</span><b>{initial.counts.pending}</b></div>
            <div className="k"><span className="os-src">Last sync</span><b style={{ fontSize: 14 }}>{when(s?.lastSyncAt ?? null)}</b></div>
          </div>
          {s?.lastSyncMessage && <p className="small muted" style={{ marginTop: 6 }}>{s.lastSyncMessage}</p>}
          {initial.failed.length > 0 && (
            <details style={{ marginTop: 8 }}><summary className="small" style={{ cursor: "pointer" }}>Items Meta rejected ({initial.failed.length})</summary>
              <ul className="small">{initial.failed.map((x) => <li key={x.retailerId}><span className="mono">{x.retailerId}</span>: {x.lastError ?? "Unknown error"}{x.productId && <> · <a href={`/portal/store/products/${x.productId}/`}>Fix product</a></>}</li>)}</ul>
            </details>
          )}
          {initial.runs.length > 0 && (
            <details style={{ marginTop: 8 }}><summary className="small" style={{ cursor: "pointer" }}>Sync history</summary>
              <table className="os-dns" style={{ marginTop: 6 }}><thead><tr><th>When</th><th>Type</th><th>Result</th></tr></thead>
                <tbody>{initial.runs.map((r) => <tr key={r.id}><td>{when(r.startedAt)}</td><td>{r.kind}</td><td className={r.status === "failed" ? "red" : ""}>{r.message ?? r.status}</td></tr>)}</tbody></table>
            </details>
          )}
          <a className="btn btn-outline btn-sm" style={{ marginTop: 8 }} href="/api/portal/store/meta-catalog?report=1"><Download size={13} /> Download sync report</a>
        </div>
      )}
    </div>
  );
}
