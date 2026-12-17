"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function CancelSameDay({ id }: { id: string }) {
  const router = useRouter();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/portal/same-day/orders/${id}/cancel/`, { method: "POST" });
      if (!r.ok) setErr((await r.json().catch(() => ({}))).error?.message ?? "Could not cancel. Please try again.");
      setAsk(false); router.refresh();
    } catch { setErr("No internet connection. Please try again."); } finally { setBusy(false); }
  }
  return (
    <div className="col" style={{ gap: 8 }}>
      {ask ? <span className="row wrap" style={{ gap: 8 }}><span className="small b">Cancel this delivery?</span><button type="button" className="btn btn-sm btn-orange" onClick={go} disabled={busy}>{busy ? "Cancelling…" : "Yes, cancel"}</button><button type="button" className="btn btn-sm btn-outline" onClick={() => setAsk(false)} disabled={busy}>No, keep it</button></span>
        : <button type="button" className="btn btn-sm btn-outline" style={{ alignSelf: "flex-start" }} onClick={() => setAsk(true)}>Cancel delivery</button>}
      {err && <p className="err small" role="alert" style={{ margin: 0 }}>{err}</p>}
    </div>
  );
}
