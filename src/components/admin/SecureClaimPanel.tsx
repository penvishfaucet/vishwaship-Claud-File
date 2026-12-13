"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { SECURE, secureMaxPayoutPaise } from "@/lib/secure";

const rs = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Admin → Tickets: settle a Vishwaship Secure claim — assessed loss → capped payout to the customer's wallet. */
export function SecureClaimPanel(props: { ticketId: string; invoicePaise: number; feePaise: number; canSettle: boolean; settled: boolean }) {
  const router = useRouter();
  const [loss, setLoss] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const lossPaise = Math.round((Number(loss) || 0) * 100);
  const payout = lossPaise > 0 ? secureMaxPayoutPaise(lossPaise, props.invoicePaise) : 0;
  const share = props.invoicePaise <= SECURE.fullCoverUptoPaise ? "100%" : "80%";
  async function settle() {
    if (!(payout > 0)) { setMsg("Enter the assessed loss (product value, no GST or freight)."); return; }
    if (!window.confirm(`Credit ${rs(payout)} to the customer's wallet and resolve this claim?`)) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/admin/tickets/${props.ticketId}/secure-settle`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lossRupees: Number(loss), note: note.trim() || undefined }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message ?? "Could not settle the claim");
      setMsg(j.replayed ? "Already settled earlier." : `Settled: ${rs(j.payoutPaise)} credited.`);
      router.refresh();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="note small" role="region" aria-label="Vishwaship Secure claim">
      <p className="b" style={{ margin: 0 }}>Vishwaship Secure claim</p>
      <p style={{ margin: "4px 0" }}>Insured invoice value {rs(props.invoicePaise)} · Secure fee paid {rs(props.feePaise)} + GST · cover {share} of the loss. Check: POD remark / report time, invoice, packing and damage photos, courier&apos;s carrier-risk claim raised.</p>
      {props.settled ? <p style={{ margin: 0 }}>This claim is settled.</p> : props.canSettle ? (
        <div className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
          <label className="field" style={{ margin: 0 }}><span className="tiny">Assessed loss (₹)</span><input className="input" type="number" min="1" value={loss} onChange={(e) => setLoss(e.target.value)} style={{ maxWidth: 150 }} /></label>
          <label className="field" style={{ margin: 0, flex: 1, minWidth: 180 }}><span className="tiny">Note to customer (optional)</span><input className="input" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} /></label>
          <button type="button" className="btn btn-primary" disabled={busy || !(payout > 0)} onClick={settle}>{busy ? "Settling…" : payout > 0 ? `Pay ${rs(payout)} to wallet` : "Pay to wallet"}</button>
        </div>
      ) : <p style={{ margin: 0 }}>Only finance staff can settle claims.</p>}
      {msg && <p role="status" style={{ margin: "4px 0 0" }}>{msg}</p>}
    </div>
  );
}
