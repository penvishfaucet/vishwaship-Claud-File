"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Seller-side COD confirmation: the buyer has not tapped Confirm on WhatsApp yet, but the seller has
 * confirmed the order themselves (e.g. spoke to the buyer on a call). Releases the hold — the order then
 * shows "Confirmed by <store>" — and opens the courier step so it can be shipped right away.
 */
export function SellerCodConfirm({ confirmationId, orderId, storeName, label = "Confirm & Assign Courier", className = "oc-btn", after = "courier" }: {
  confirmationId: string; orderId: string; storeName?: string; label?: string; className?: string;
  /** courier: open the courier step after confirming; refresh: just reload the page. */
  after?: "courier" | "refresh";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function go() {
    const who = storeName ? `"Confirmed by ${storeName}"` : "confirmed by you";
    if (!confirm(`The buyer has not confirmed this COD order on WhatsApp yet.\n\nConfirm it yourself (for example, after talking to the buyer on a call) and ship it? The order will show as ${who}.`)) return;
    setBusy(true); setErr("");
    const r = await fetch(`/api/portal/cod/${confirmationId}/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "confirm" }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setBusy(false); setErr(j.error?.message ?? "Could not confirm the order"); router.refresh(); return; }
    if (after === "courier") router.push(`/portal/orders/new/?draft=${orderId}&step=courier`);
    else { setBusy(false); router.refresh(); }
  }
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={go} title="Buyer hasn't replied on WhatsApp — confirm this COD order yourself and ship it">{busy ? "Confirming…" : label}</button>
      {err && <span className="tiny" style={{ color: "#b91c1c" }} role="alert">{err}</span>}
    </>
  );
}
