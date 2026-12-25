"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

/** Sales360 → Customers & plan links, client pieces. Every right is checked again on the server. */
type R = { ok: boolean; text: string; path?: string };
async function send(body: Record<string, unknown>): Promise<R> {
  try {
    const r = await fetch("/api/admin/sales360/plans/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, text: r.ok ? j.message ?? "Saved" : j.error?.message ?? "Something went wrong", path: j.path };
  } catch { return { ok: false, text: "No internet connection. Check and try again." }; }
}

export function PlanLinkForm({ plans, base }: { plans: Array<{ id: string; name: string }>; base: string }) {
  const [brand, setBrand] = useState("");
  const [origin, setOrigin] = useState("");
  const [plan, setPlan] = useState(plans[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<R | null>(null);
  const [made, setMade] = useState<{ url: string; brand: string; plan: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const router = useRouter();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setM(null); setMade(null); setCopied(false);
    const r = await send({ op: "link", brand: brand.trim(), origin, listId: plan });
    setBusy(false); setM(r);
    if (r.ok && r.path) { setMade({ url: base + r.path, brand: brand.trim(), plan: plans.find((p) => p.id === plan)?.name ?? "" }); setBrand(""); router.refresh(); }
  };
  return (
    <form onSubmit={submit}>
      <div className="spl-plans" role="radiogroup" aria-label="Plan">{plans.map((p) => <button key={p.id} type="button" role="radio" aria-checked={plan === p.id} className={plan === p.id ? "on" : ""} onClick={() => setPlan(p.id)}>{p.name}</button>)}</div>
      <div className="spl-form">
        <label>Customer or business name<input className="input" required minLength={2} maxLength={80} value={brand} onChange={(e) => setBrand(e.target.value)} /></label>
        <label>Pickup PIN<input className="input" required inputMode="numeric" pattern="[1-9][0-9]{5}" maxLength={6} value={origin} onChange={(e) => setOrigin(e.target.value.replace(/\D/g, ""))} /></label>
        <button className="s3-btn pri" disabled={busy || !plan}>{busy ? "Making…" : "Make link"}</button>
      </div>
      {m && <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p>}
      {made && (
        <div className="spl-made"><input className="input" readOnly value={made.url} aria-label="New rate link" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="s3-btn" onClick={async () => { try { await navigator.clipboard.writeText(made.url); setCopied(true); } catch { /* clipboard blocked */ } }}>{copied ? "Copied" : "Copy"}</button>
          <a className="s3-btn wa" target="_blank" rel="noopener" href={`https://wa.me/?text=${encodeURIComponent(`Hello ${made.brand}, here are your Vishwaship shipping rates (${made.plan} plan): ${made.url}`)}`}>Send on WhatsApp</a>
        </div>
      )}
    </form>
  );
}

export function SendKyc({ orgId, to, again }: { orgId: string; to: Array<{ id: string; name: string }>; again: boolean }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<R | null>(null);
  const router = useRouter();
  const go = async (id: string) => { setBusy(true); const r = await send({ op: "send_kyc", orgId, to: id }); setBusy(false); setM(r); setAsk(false); if (r.ok) router.refresh(); };
  return (
    <>
      {ask ? <>{to.map((t) => <button key={t.id} type="button" className="s3-btn sm pri" disabled={busy} onClick={() => go(t.id)}>To {t.name}</button>)}<button type="button" className="s3-btn sm" disabled={busy} onClick={() => setAsk(false)}>Cancel</button></>
        : <button type="button" className="s3-btn sm" onClick={() => { setM(null); setAsk(true); }}>{again ? "Send KYC again" : "Send KYC for approval"}</button>}
      {m && <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p>}
    </>
  );
}
