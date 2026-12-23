"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

/** Accept the courier's weight: the amount is debited from the wallet now. Asks once before it does. */
export function AcceptWeight({ id, amount }: { id: string; amount: string }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const router = useRouter();
  if (!ask) return <button type="button" className="btn btn-sm btn-navy" onClick={() => setAsk(true)}>Accept</button>;
  return (
    <span className="col" style={{ gap: 6 }}>
      <span className="tiny">Accept the courier weight? {amount} will be debited from your wallet now.</span>
      <span className="row" style={{ gap: 6 }}>
        <button type="button" className="btn btn-sm btn-navy" disabled={busy} onClick={async () => {
          setBusy(true); setErr("");
          const r = await fetch(`/api/portal/disputes/${id}/accept`, { method: "POST" }).catch(() => null);
          setBusy(false);
          if (r?.ok) router.refresh(); else setErr((await r?.json().catch(() => null))?.error?.message ?? "Could not accept. Please try again.");
        }}>{busy ? "Please wait…" : "Yes, accept"}</button>
        <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={() => setAsk(false)}>Cancel</button>
      </span>
      {err && <span className="tiny t-debit" role="alert">{err}</span>}
    </span>
  );
}
