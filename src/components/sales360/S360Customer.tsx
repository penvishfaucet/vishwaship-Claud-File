"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ACCESS_KEYS, type Grant } from "@/lib/sales360-access";

/** Sales360 → Customer profile client pieces. Every right and limit is checked again on the server. */
type M = { ok: boolean; text: string } | null;
async function send(body: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
  try {
    const r = await fetch("/api/admin/sales360/customer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, text: r.ok ? j.message ?? "Saved" : j.error?.message ?? "Something went wrong" };
  } catch { return { ok: false, text: "No internet connection. Check and try again — nothing is posted twice." }; }
}
function useSend() {
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<M>(null);
  const router = useRouter();
  const run = async (body: Record<string, unknown>) => { setBusy(true); setM(null); const r = await send(body); setBusy(false); setM(r); if (r.ok) router.refresh(); return r.ok; };
  return { busy, m, setM, run };
}
const Msg = ({ m }: { m: M }) => (m ? <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p> : null);
const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export function RatePlans({ orgId, customer, lists }: { orgId: string; customer: string; lists: Array<{ id: string; name: string; kind: string; isDefault: boolean; active: boolean; ownerOnly: boolean }> }) {
  const [ask, setAsk] = useState("");
  const { busy, m, run } = useSend();
  return (
    <>
      <ul className="s3c-plans">{lists.map((l) => (
        <li key={l.id} className={l.active ? "on" : ""}>
          <div><b>{l.name}</b><div className="s3-muted">{l.kind === "flat" ? "Flat rates" : "Zone rates"}{l.isDefault ? " · default for new customers" : ""}</div></div>
          {l.active ? <span className="s3-pill green">Active</span> : l.ownerOnly ? <span className="s3-muted">Only the owner can activate</span>
            : ask === l.id ? null : <button className="s3-btn sm" disabled={busy} onClick={() => setAsk(l.id)}>Activate</button>}
          {ask === l.id && (
            <div className="s3c-ask">
              <span>Activate “{l.name}” for <b>{customer}</b>? It replaces this customer&apos;s current margins for new bookings.</span>
              <div className="row wrap" style={{ gap: 8 }}><button className="s3-btn sm pri" disabled={busy} onClick={async () => { await run({ op: "plan", orgId, listId: l.id }); setAsk(""); }}>{busy ? "Activating…" : "Yes, activate"}</button><button className="s3-btn sm" disabled={busy} onClick={() => setAsk("")}>Cancel</button></div>
            </div>
          )}
        </li>
      ))}</ul>
      <Msg m={m} />
    </>
  );
}

type MarginRow = { key: string; label: string; ownBps: number | null; defaultBps: number; nowBps: number; upliftBps: number; lowestBps: number };
export function MarginForm({ orgId, rows }: { orgId: string; rows: MarginRow[] }) {
  const start = () => Object.fromEntries(rows.map((r) => [r.key, r.ownBps === null ? "" : String(r.ownBps / 100)]));
  const [v, setV] = useState<Record<string, string>>(start);
  const { busy, m, setM, run } = useSend();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const margins: Record<string, number | null> = {};
    // only the boxes that changed are sent
    for (const r of rows) {
      const t = (v[r.key] ?? "").trim(), bps = t === "" ? null : Math.round(Number(t) * 100);
      if (bps !== null && !(bps >= 0 && bps <= 50_000)) { setM({ ok: false, text: `${r.label}: enter 0–500%` }); return; }
      if (bps !== r.ownBps) margins[r.key] = bps;
    }
    await run({ op: "margins", orgId, margins });
  };
  return (
    <form onSubmit={save}>
      <div className="s3c-margins">
        {rows.map((r) => (
          <label key={r.key}>
            <span><b>{r.label}</b><small className="s3-muted">Default {r.defaultBps / 100}% · charged now {r.nowBps / 100}%{r.upliftBps ? ` (rate +${r.upliftBps / 100}% first)` : ""}{r.lowestBps ? ` · lowest ${r.lowestBps / 100}%` : ""}</small></span>
            <input className="input" type="number" inputMode="decimal" step="0.01" min={r.lowestBps / 100} max="500" placeholder="default" value={v[r.key] ?? ""} onChange={(e) => setV((x) => ({ ...x, [r.key]: e.target.value }))} aria-label={`${r.label} margin %`} />
          </label>
        ))}
      </div>
      <button className="s3-btn pri" disabled={busy} style={{ marginTop: 10 }}>{busy ? "Saving…" : "Save margins"}</button>
      <Msg m={m} />
    </form>
  );
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
export function WalletForm({ orgId, customer, balancePaise, leftPaise }: { orgId: string; customer: string; balancePaise: number; leftPaise: number | null }) {
  const [dir, setDir] = useState<"credit" | "debit">("credit");
  const [amt, setAmt] = useState("");
  const [reason, setReason] = useState("");
  const [ask, setAsk] = useState(false);
  const [key, setKey] = useState(newKey);
  const { busy, m, setM, run } = useSend();
  const paise = Math.round(Number(amt) * 100);
  const next = (e: React.FormEvent) => {
    e.preventDefault(); setM(null);
    if (!(paise > 0)) return setM({ ok: false, text: "Enter an amount" });
    if (reason.trim().length < 5) return setM({ ok: false, text: "Write the reason (5 letters or more)" });
    setAsk(true);
  };
  const post = async () => {
    const ok = await run({ op: "wallet", orgId, dir, amountPaise: paise, reason: reason.trim(), key });
    setAsk(false);
    if (ok) { setAmt(""); setReason(""); setKey(newKey()); }
  };
  return (
    <form onSubmit={next} className="s3c-form">
      <div className="s3-chips" role="radiogroup" aria-label="Credit or debit">
        <button type="button" role="radio" aria-checked={dir === "credit"} disabled={ask} className={`s3-chip ${dir === "credit" ? "on" : ""}`} onClick={() => setDir("credit")}>＋ Credit (add money)</button>
        <button type="button" role="radio" aria-checked={dir === "debit"} disabled={ask} className={`s3-chip ${dir === "debit" ? "on" : ""}`} onClick={() => setDir("debit")}>− Debit (take money)</button>
      </div>
      {dir === "credit" && leftPaise !== null && <p className="s3-muted" style={{ margin: 0 }}>Your credit limit left today: {inr(leftPaise / 100)}</p>}
      <div className="field"><label htmlFor="cw-amt">Amount (₹)</label><input id="cw-amt" className="input" type="number" inputMode="decimal" step="0.01" min="0.01" max="100000" value={amt} disabled={ask} onChange={(e) => setAmt(e.target.value)} /></div>
      <div className="field"><label htmlFor="cw-rsn">Reason (saved in the passbook)</label><input id="cw-rsn" className="input" maxLength={200} value={reason} disabled={ask} onChange={(e) => setReason(e.target.value)} /></div>
      {ask ? (
        <div className="s3c-ask">
          <span><b>{dir === "credit" ? "Credit" : "Debit"} {inr(paise / 100)}</b> {dir === "credit" ? "to" : "from"} <b>{customer}</b>? Wallet {inr(balancePaise / 100)} → {inr((balancePaise + (dir === "credit" ? paise : -paise)) / 100)}</span>
          <div className="row wrap" style={{ gap: 8 }}><button type="button" className="s3-btn pri" disabled={busy} onClick={post}>{busy ? "Posting…" : `Yes, ${dir}`}</button><button type="button" className="s3-btn" disabled={busy} onClick={() => setAsk(false)}>Cancel</button></div>
        </div>
      ) : <button className="s3-btn pri" style={{ justifySelf: "start" }}>Continue</button>}
      <Msg m={m} />
    </form>
  );
}

export function KycReview({ orgId, docId, label }: { orgId: string; docId: string; label: string }) {
  const [reason, setReason] = useState("");
  const { busy, m, run } = useSend();
  const go = (status: string) => run({ op: "kyc", orgId, docId, status, reason });
  return (
    <div className="s3c-form">
      <input className="input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Reason (needed to reject / ask changes)" aria-label={`Reason for ${label}`} />
      <div className="row wrap" style={{ gap: 6 }}>
        <button className="s3-btn sm pri" disabled={busy} onClick={() => go("approved")}>Approve</button>
        <button className="s3-btn sm" disabled={busy} onClick={() => go("changes_requested")}>Ask changes</button>
        <button className="s3-btn sm" disabled={busy} onClick={() => go("rejected")}>Reject</button>
      </div>
      <Msg m={m} />
    </div>
  );
}

export function KycManual({ orgId, customer }: { orgId: string; customer: string }) {
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState(false);
  const { busy, m, run } = useSend();
  return (
    <div className="s3c-form">
      <input className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Note (only staff see it)" aria-label="Note" />
      {ask ? (
        <div className="s3c-ask"><span>Approve KYC of <b>{customer}</b> without documents? Their KYC rates start at once and they get the approval email.</span>
          <div className="row wrap" style={{ gap: 8 }}><button className="s3-btn sm pri" disabled={busy} onClick={async () => { await run({ op: "kyc_manual", orgId, note }); setAsk(false); }}>{busy ? "Approving…" : "Yes, approve"}</button><button className="s3-btn sm" disabled={busy} onClick={() => setAsk(false)}>Cancel</button></div></div>
      ) : <button className="s3-btn sm" style={{ justifySelf: "start" }} onClick={() => setAsk(true)}>Approve KYC without documents</button>}
      <Msg m={m} />
    </div>
  );
}

/** Owner only: who may open customer profiles and what they may change there. */
export function AccessTable({ people }: { people: Array<{ id: string; name: string; manager: boolean; grant: Grant; role: string[] }> }) {
  return <div className="s3c-access">{people.map((p) => <AccessRow key={p.id} p={p} />)}</div>;
}
function AccessRow({ p }: { p: { id: string; name: string; manager: boolean; grant: Grant; role: string[] } }) {
  const [g, setG] = useState(p.grant);
  const { busy, m, run } = useSend();
  const dirty = JSON.stringify(g) !== JSON.stringify(p.grant);
  const toggle = (k: (typeof ACCESS_KEYS)[number]["key"], on: boolean) => setG((x) => k === "link" ? { ...x, link: on } : k === "profile" && !on ? { ...x, profile: false, plan: false, pricing: false, wallet: false, kyc: false } : { ...x, [k]: on, profile: true });
  return (
    <section aria-label={p.name}>
      <div><b>{p.name}</b> <span className="s3-muted">{p.manager ? "Sales manager · all customers" : p.role.includes("profile") ? "All customers (from their staff role)" : "Only customers whose lead is assigned to them"}</span></div>
      <div className="s3c-switches">{ACCESS_KEYS.map((k) => (
        <label key={k.key} className="check small" title={k.help}><input type="checkbox" checked={g[k.key] || p.role.includes(k.key)} disabled={p.role.includes(k.key)} onChange={(e) => toggle(k.key, e.target.checked)} /> {k.label}{p.role.includes(k.key) ? " (staff role)" : ""}</label>
      ))}</div>
      {g.wallet && <label className="small s3c-limit">Credit limit per day ₹ <input className="input" type="number" inputMode="numeric" min={0} max={100000} value={g.walletDay} onChange={(e) => setG((x) => ({ ...x, walletDay: Number(e.target.value) }))} /></label>}
      {dirty && <button className="s3-btn sm pri" disabled={busy} onClick={() => run({ op: "access", userId: p.id, ...g })}>{busy ? "Saving…" : "Save"}</button>}
      <Msg m={m} />
    </section>
  );
}
