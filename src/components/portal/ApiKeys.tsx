"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { KeyRound, Settings2 } from "lucide-react";

const SCOPES: Array<{ key: string; label: string }> = [
  { key: "orders:write", label: "Create and cancel orders" },
  { key: "shipments:write", label: "Book orders with a courier (uses wallet)" },
  { key: "orders:read", label: "See orders and pickup addresses" },
  { key: "quotes:read", label: "Get courier rates" },
  { key: "tracking:read", label: "Track shipments" },
  { key: "labels:read", label: "Download shipping labels" },
  { key: "ndr:write", label: "NDR actions" },
];
const PRESETS: Array<{ key: string; label: string; scopes: string[]; autoBook: string }> = [
  { key: "store", label: "Store connection — orders auto placed on Vishwaship (recommended)", scopes: ["orders:write", "shipments:write", "orders:read", "quotes:read", "tracking:read", "labels:read"], autoBook: "rules" },
  { key: "orders", label: "Orders only — I book them myself in the portal", scopes: ["orders:write", "orders:read", "tracking:read"], autoBook: "off" },
  { key: "track", label: "Tracking only (read-only, safest)", scopes: ["tracking:read", "orders:read"], autoBook: "off" },
  { key: "custom", label: "Custom — choose permissions", scopes: [], autoBook: "off" },
];
const AUTO_LABEL: Record<string, string> = { off: "Off — orders wait in New", rules: "My Auto-Assign rules", cheapest: "Cheapest courier" };

type Key = { id: string; label: string; scopes: string[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; expiresAt: string | null; orgName?: string;
  dailyOrderLimit?: number; maxOrderValuePaise?: number; allowedIps?: string[]; autoBook?: string };
type Limits = { dailyOrderLimit: string; maxOrderValueRupees: string; allowedIps: string; autoBook: string };

const toBody = (l: Limits) => ({
  dailyOrderLimit: Number(l.dailyOrderLimit), maxOrderValueRupees: Number(l.maxOrderValueRupees), autoBook: l.autoBook,
  allowedIps: l.allowedIps.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
});

function LimitFields({ v, set, showAuto }: { v: Limits; set: (l: Limits) => void; showAuto: boolean }) {
  return (
    <>
      {showAuto && (
        <div className="field mt8"><label htmlFor="kab">Auto-book new orders</label>
          <select id="kab" className="select" value={v.autoBook} onChange={(e) => set({ ...v, autoBook: e.target.value })}>
            {Object.entries(AUTO_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <span className="tiny muted">On = every order your store sends is booked at once and charged from your wallet. No balance = not booked.</span>
        </div>
      )}
      <div className="grid2 mt8" style={{ gap: 8 }}>
        <div className="field"><label htmlFor="kdl">Max orders per day</label><input id="kdl" className="input" type="number" min={1} max={5000} required value={v.dailyOrderLimit} onChange={(e) => set({ ...v, dailyOrderLimit: e.target.value })} /></div>
        <div className="field"><label htmlFor="kmv">Max value per order (₹)</label><input id="kmv" className="input" type="number" min={100} max={500000} required value={v.maxOrderValueRupees} onChange={(e) => set({ ...v, maxOrderValueRupees: e.target.value })} /></div>
      </div>
      <div className="field mt8"><label htmlFor="kip">Allowed server IPs (optional)</label>
        <input id="kip" className="input mono" value={v.allowedIps} onChange={(e) => set({ ...v, allowedIps: e.target.value })} placeholder="e.g. 49.36.12.7, 103.21.4.*" />
        <span className="tiny muted">Empty = any IP. Add your store server’s IP so a stolen key is useless elsewhere.</span>
      </div>
    </>
  );
}

/**
 * Shared API-credential manager.
 *  - Customer portal: endpoint=/api/portal/api-keys (own workspace only).
 *  - Admin portal:    endpoint=/api/admin/api-keys + orgs list (owner issues keys for a customer).
 * The secret is shown once after Generate/Rotate and is never sent to the browser again.
 */
export function ApiKeys({ keys, endpoint = "/api/portal/api-keys", orgs }: { keys: Key[]; endpoint?: string; orgs?: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const admin = !!orgs;
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [orgId, setOrgId] = useState(orgs?.[0]?.id ?? "");
  const [expiry, setExpiry] = useState("");
  const [preset, setPreset] = useState("store");
  const [scopes, setScopes] = useState<string[]>(PRESETS[0].scopes);
  const [limits, setLimits] = useState<Limits>({ dailyOrderLimit: "500", maxOrderValueRupees: "100000", allowedIps: "", autoBook: "rules" });
  const [edit, setEdit] = useState<{ id: string; l: Limits } | null>(null);
  const [shown, setShown] = useState<{ id: string; secret: string; rotated?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function choosePreset(k: string) {
    setPreset(k);
    const p = PRESETS.find((x) => x.key === k)!;
    if (k !== "custom") { setScopes(p.scopes); setLimits({ ...limits, autoBook: p.autoBook }); }
  }
  async function create(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    const body = { label, scopes, ...toBody({ ...limits, autoBook: scopes.includes("shipments:write") ? limits.autoBook : "off" }), ...(expiry ? { expiresInDays: Number(expiry) } : {}), ...(admin ? { orgId } : {}) };
    const r = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json(); setBusy(false);
    if (!r.ok) { setErr(j.error?.issues?.[0]?.message ?? j.error?.message ?? "Could not create key"); return; }
    setShown(j); setOpen(false); setLabel(""); router.refresh();
  }
  async function saveLimits(e: React.FormEvent) {
    e.preventDefault(); if (!edit) return; setBusy(true); setErr(null);
    const r = await fetch(endpoint, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: edit.id, ...toBody(edit.l) }) });
    const j = await r.json(); setBusy(false);
    if (!r.ok) { setErr(j.error?.issues?.[0]?.message ?? j.error?.message ?? "Could not save limits"); return; }
    setEdit(null); router.refresh();
  }
  async function rotate(id: string) {
    if (!confirm("Rotate this key? A new secret is created and the current secret stops working immediately. Update your integration with the new secret.")) return;
    const r = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
    const j = await r.json();
    if (!r.ok) { setErr(j.error?.message ?? "Could not rotate"); return; }
    setShown({ ...j, rotated: true }); router.refresh();
  }
  async function revoke(id: string) {
    if (!confirm("Revoke this key? Integrations using it will stop working immediately.")) return;
    await fetch(`${endpoint}?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    router.refresh();
  }
  return (
    <>
      <div className="row between wrap mb12" style={{ gap: 8 }}>
        <p className="small muted" style={{ margin: 0, maxWidth: 640 }}>{admin ? "Issue API credentials for a customer workspace. Each key can only act for that customer." : "Keys give your store or software access to your Vishwaship account only — nothing else."} Send <span className="mono">Authorization: Bearer &lt;API Key&gt;.&lt;API Secret&gt;</span> to <span className="mono">/api/v1</span>.</p>
        <button className="btn btn-orange" onClick={() => setOpen(true)} disabled={admin && !orgs?.length}><KeyRound size={16} /> Generate Key</button>
      </div>
      {shown && (
        <div className="note mb12" role="alert">
          <b>{shown.rotated ? "Key rotated — the old secret no longer works." : "API credentials created."} Copy the secret now — it won’t be shown again.</b>
          <dl className="kv-list mt8"><dt>API Key</dt><dd className="mono">{shown.id}</dd><dt>API Secret</dt><dd className="mono" style={{ wordBreak: "break-all" }}>{shown.secret}</dd></dl>
          <div className="row mt8" style={{ gap: 8 }}>
            <button className="btn btn-sm btn-outline" onClick={() => navigator.clipboard.writeText(`${shown.id}.${shown.secret}`)}>Copy Bearer value</button>
            <button className="btn btn-sm btn-outline" onClick={() => setShown(null)}>I’ve saved it</button>
          </div>
          <p className="tiny muted mt8" style={{ marginBottom: 0 }}>Never share the secret on WhatsApp or email. Vishwaship staff will never ask for it.</p>
        </div>
      )}
      {err && <p className="err small" role="alert">{err}</p>}
      {open && (
        <div className="modal-bg" role="dialog" aria-modal="true" aria-labelledby="gk-h" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <form className="modal card" style={{ padding: 20, maxWidth: 520, maxHeight: "90vh", overflow: "auto" }} onSubmit={create}>
            <h2 id="gk-h" style={{ fontSize: 18, marginTop: 0 }}>Generate API credentials</h2>
            {admin && <div className="field"><label htmlFor="ko">Customer workspace</label><select id="ko" className="select" value={orgId} onChange={(e) => setOrgId(e.target.value)}>{orgs!.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>}
            <div className="field mt8"><label htmlFor="kl">Name (where you will use it)</label><input id="kl" className="input" required minLength={2} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="My website / Shopify store" /></div>
            <div className="field mt8"><label htmlFor="kp">What should this key do?</label><select id="kp" className="select" value={preset} onChange={(e) => choosePreset(e.target.value)}>{PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></div>
            <fieldset className="mt8" style={{ border: 0, padding: 0 }}>
              <legend className="small b">Permissions</legend>
              {SCOPES.map((s) => <label key={s.key} className="check small" style={{ display: "flex", gap: 8 }}><input type="checkbox" checked={scopes.includes(s.key)} onChange={(e) => { setPreset("custom"); setScopes(e.target.checked ? [...scopes, s.key] : scopes.filter((x) => x !== s.key)); }} />{s.label} <span className="mono tiny muted">{s.key}</span></label>)}
            </fieldset>
            <LimitFields v={limits} set={setLimits} showAuto={scopes.includes("shipments:write") && scopes.includes("orders:write")} />
            <div className="field mt8"><label htmlFor="ke">Expires</label><select id="ke" className="select" value={expiry} onChange={(e) => setExpiry(e.target.value)}><option value="">Never</option><option value="30">In 30 days</option><option value="90">In 90 days</option><option value="365">In 1 year</option></select></div>
            <div className="row mt12" style={{ gap: 8 }}><button className="btn btn-orange" disabled={busy || !scopes.length}>{busy ? "Creating…" : "Generate"}</button><button type="button" className="btn btn-outline" onClick={() => setOpen(false)}>Cancel</button></div>
          </form>
        </div>
      )}
      {edit && (
        <div className="modal-bg" role="dialog" aria-modal="true" aria-labelledby="ek-h" onClick={(e) => e.target === e.currentTarget && setEdit(null)}>
          <form className="modal card" style={{ padding: 20, maxWidth: 520 }} onSubmit={saveLimits}>
            <h2 id="ek-h" style={{ fontSize: 18, marginTop: 0 }}>Key limits <span className="mono tiny muted">{edit.id}</span></h2>
            <LimitFields v={edit.l} set={(l) => setEdit({ ...edit, l })} showAuto={!!keys.find((k) => k.id === edit.id)?.scopes.includes("shipments:write")} />
            <div className="row mt12" style={{ gap: 8 }}><button className="btn btn-orange" disabled={busy}>{busy ? "Saving…" : "Save limits"}</button><button type="button" className="btn btn-outline" onClick={() => setEdit(null)}>Cancel</button></div>
          </form>
        </div>
      )}
      <div className="card p0 tbl-wrap">
        <table className="tbl"><thead><tr>{admin && <th>Customer</th>}<th>Name</th><th>API Key</th><th>Permissions</th><th>Limits</th><th>Last used</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {keys.length === 0 && <tr><td colSpan={admin ? 8 : 7} className="small muted center">No API keys yet. Click Generate Key.</td></tr>}
            {keys.map((k) => {
              const expired = k.expiresAt && new Date(k.expiresAt).getTime() < Date.now();
              const status = k.revokedAt ? "Revoked" : expired ? "Expired" : "Active";
              return (
                <tr key={k.id}>
                  {admin && <td className="small">{k.orgName}</td>}
                  <td>{k.label}<div className="tiny muted">Created {new Date(k.createdAt).toLocaleDateString("en-IN")} · Expires {k.expiresAt ? new Date(k.expiresAt).toLocaleDateString("en-IN") : "never"}</div></td>
                  <td className="mono tiny">{k.id}</td><td className="tiny">{k.scopes.join(", ")}</td>
                  <td className="tiny">{k.dailyOrderLimit ?? 500}/day · ≤ ₹{((k.maxOrderValuePaise ?? 10_000_000) / 100).toLocaleString("en-IN")}<br />Auto-book: {AUTO_LABEL[k.autoBook ?? "off"]?.split(" —")[0]}<br />IPs: {k.allowedIps?.length ? k.allowedIps.join(", ") : "any"}</td>
                  <td className="small">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString("en-IN") : "Never"}</td>
                  <td><span className={`chip ${status === "Active" ? "c-active" : "c-cancelled"}`}>{status}</span></td>
                  <td>{status === "Active" && <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                    <button className="btn btn-sm btn-outline" onClick={() => setEdit({ id: k.id, l: { dailyOrderLimit: String(k.dailyOrderLimit ?? 500), maxOrderValueRupees: String((k.maxOrderValuePaise ?? 10_000_000) / 100), allowedIps: (k.allowedIps ?? []).join(", "), autoBook: k.autoBook ?? "off" } })}><Settings2 size={14} /> Limits</button>
                    <button className="btn btn-sm btn-outline" onClick={() => rotate(k.id)}>Rotate</button><button className="btn btn-sm btn-outline" onClick={() => revoke(k.id)}>Revoke</button></div>}</td>
                </tr>
              );
            })}
          </tbody></table>
      </div>
    </>
  );
}
