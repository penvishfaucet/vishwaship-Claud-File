"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Form = "reattempt" | "update_address";
const istDay = (plus: number) => new Date(Date.now() + 5.5 * 3600_000 + plus * 86_400_000).toISOString().slice(0, 10);

export function NdrActions({ caseId }: { caseId: string }) {
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<null | Form>(null);
  const [f, setF] = useState({ line1: "", mobile: "", date: "", comments: "" });
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  async function act(kind: Form | "rto") {
    if (kind === "rto" && !confirm("Return this shipment to origin? RTO charges apply.")) return;
    setBusy(true); setErr(null);
    const { line1, ...rest } = f;
    try {
      const r = await fetch(`/api/portal/ndr/${caseId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: kind, ...(kind === "rto" ? {} : rest), ...(kind === "update_address" ? { line1 } : {}) }) });
      if (!r.ok) { setErr((await r.json().catch(() => null))?.error?.message ?? "Failed. Please try again."); return; }
      setMode(null);
      router.refresh();
    } catch { setErr("No connection. Please try again."); }
    finally { setBusy(false); }
  }
  if (mode) {
    return (
      <form className="col" style={{ gap: 6, minWidth: 220 }} onSubmit={(e) => { e.preventDefault(); act(mode); }}>
        {mode === "update_address" && <input className="input" aria-label="Corrected address" placeholder="Corrected address" required minLength={5} maxLength={200} value={f.line1} onChange={set("line1")} />}
        <input className="input" aria-label="Alternate mobile (optional)" placeholder="Alternate mobile (optional)" inputMode="tel" maxLength={15} value={f.mobile} onChange={set("mobile")} />
        <label className="tiny muted">Deliver on (optional)<input className="input" type="date" min={istDay(1)} max={istDay(7)} value={f.date} onChange={set("date")} /></label>
        <input className="input" aria-label="Message for the courier (optional)" placeholder="Message for the courier (optional)" maxLength={200} value={f.comments} onChange={set("comments")} />
        <div className="row" style={{ gap: 6 }}><button className="btn btn-sm btn-orange" disabled={busy}>{busy ? "Sending…" : "Send to courier"}</button><button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={() => setMode(null)}>Cancel</button></div>
        {err && <span className="err tiny" role="alert">{err}</span>}
      </form>
    );
  }
  return (
    <div className="row wrap" style={{ gap: 6 }}>
      <button className="btn btn-sm btn-orange" disabled={busy} onClick={() => setMode("reattempt")}>Reattempt</button>
      <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => setMode("update_address")}>Update Address</button>
      <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => act("rto")}>Request RTO</button>
      {err && <span className="err tiny" role="alert">{err}</span>}
    </div>
  );
}
