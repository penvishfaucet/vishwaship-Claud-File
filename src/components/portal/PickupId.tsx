"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";

/**
 * Courier pickup request ID (Delhivery "PUR", 9 digits) with a copy button. Without an ID, and when the shipment
 * still waits for pickup, a "Get pickup ID" button asks the server to fetch it from the courier, or to raise the
 * pickup request for the next slot when none exists (one request per pickup address + date, as couriers require).
 */
export function PickupId({ shipmentId, pickupRef, canFetch, compact }: { shipmentId?: string; pickupRef: string | null; canFetch?: boolean; compact?: boolean }) {
  const router = useRouter();
  const [ref, setRef] = useState(pickupRef);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const shown = ref ?? pickupRef;

  async function getId() {
    if (!shipmentId) return;
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/portal/shipments/${shipmentId}/pickup-id`, { method: "POST" }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r || !r.ok) { setMsg({ ok: false, text: j.error?.message ?? "Could not get the pickup ID. Please try again." }); return; }
    if (j.pickupRef) setRef(j.pickupRef);
    setMsg(j.pickupRef ? null : { ok: true, text: j.message ?? "Pickup requested" });
    router.refresh();
  }

  return (
    <span className="pur" style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6, maxWidth: "100%" }}>
      {shown ? (
        <>
          <span className={compact ? "tiny" : "small"}>{compact ? "PUR" : "Pickup ID (PUR)"}: <b className="mono">{shown}</b></span>
          <button type="button" className="btn btn-sm btn-soft" style={{ padding: "2px 6px", minHeight: 0 }} aria-label={`Copy pickup ID ${shown}`} title="Copy pickup ID"
            onClick={() => { navigator.clipboard?.writeText(shown).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}>
            {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
          </button>
          <span className="sr-only" role="status">{copied ? "Copied" : ""}</span>
        </>
      ) : canFetch && shipmentId ? (
        <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={getId} title="Get the courier's pickup request ID, or create the pickup request">
          <RefreshCw size={13} aria-hidden className={busy ? "spin" : undefined} /> {busy ? "Getting…" : "Get pickup ID"}
        </button>
      ) : !compact ? <span className="small muted">Pickup ID (PUR): —</span> : null}
      {msg && <span className={`tiny ${msg.ok ? "muted" : "t-debit"}`} role={msg.ok ? "status" : "alert"} style={{ flexBasis: "100%" }}>{msg.text}</span>}
    </span>
  );
}
