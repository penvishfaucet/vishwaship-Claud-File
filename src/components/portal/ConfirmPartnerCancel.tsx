"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

/** Admin view only: the partner cancelled it (seen in their panel or in their mail) → close it here and refund the customer. */
export function ConfirmPartnerCancel({ shipmentId }: { shipmentId: string }) {
  const [proof, setProof] = useState(""), [busy, setBusy] = useState(false), [msg, setMsg] = useState("");
  const router = useRouter();
  async function run() {
    if (!confirm("Refund the customer's shipping charge now? Only when the courier partner's panel or mail shows this order as cancelled.")) return;
    setBusy(true); setMsg("");
    const r = await fetch(`/api/admin/shipments/${shipmentId}/confirm-cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ proof }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false); setMsg(r.ok ? j.message : j.error?.message ?? "Could not confirm");
    if (r.ok) router.refresh();
  }
  return (
    <div className="mt8">
      <label className="tiny muted" htmlFor={`cpc-${shipmentId}`}>Admin only: cancelled in the partner&apos;s panel? Write the proof (their ticket no. or refund line)</label>
      <div className="row wrap" style={{ gap: 8 }}>
        <input id={`cpc-${shipmentId}`} className="input" style={{ maxWidth: 280 }} maxLength={200} value={proof} onChange={(e) => setProof(e.target.value)} />
        <button type="button" className="btn btn-sm btn-navy" disabled={busy || proof.trim().length < 3} onClick={run}>{busy ? "Saving…" : "Partner cancelled: refund customer"}</button>
      </div>
      {msg && <div className="small" role="status">{msg}</div>}
    </div>
  );
}
