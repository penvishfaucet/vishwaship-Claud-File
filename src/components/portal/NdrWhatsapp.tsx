"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckCircle2, MessageCircle, Undo2 } from "lucide-react";

/** Client NDR page: switch the failed-delivery WhatsApp ("Deliver again" / "Return the order") on or off. */
export function NdrWhatsapp({ enabled, credits, balance, live }: { enabled: boolean; credits: number; balance: number; live: boolean }) {
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const router = useRouter();
  async function toggle() {
    const next = !on;
    setBusy(true); setErr("");
    const r = await fetch("/api/portal/notifications", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ channel: "whatsapp", event: "ndr_confirmation", enabled: next }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) { setOn(next); router.refresh(); } else setErr(j.error?.message ?? "Could not save");
  }
  return (
    <section className="card ndr-ai mb16">
      <div className="ndr-ai-head">
        <span className="ndr-ai-ic"><MessageCircle size={26} aria-hidden /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <b style={{ fontSize: 17 }}>NDR WhatsApp to the buyer</b>
          <p className="small muted" style={{ margin: "2px 0 0" }}>When a delivery fails, the buyer gets a WhatsApp: did the courier call you, do you still want the order? One tap decides it.</p>
        </div>
        <button type="button" className={`cod-switch${on ? " on" : ""}`} role="switch" aria-checked={on} onClick={toggle} disabled={busy} style={{ marginTop: 0, padding: "12px 16px", fontSize: 15 }}>
          <span>{on ? "On" : "Off"}</span><i aria-hidden><b /></i>
        </button>
      </div>
      <div className="ndr-ai-flow">
        <div className="ok"><CheckCircle2 size={18} aria-hidden /> “Deliver again” (no call came / still wants it) → re-attempt request to the courier</div>
        <div className="bad"><Undo2 size={18} aria-hidden /> “Return the order” → return (RTO) requested</div>
      </div>
      <p className="tiny muted" style={{ margin: "8px 0 0" }}>
        {credits} credit{credits === 1 ? "" : "s"} per message · your balance: <b>{balance.toLocaleString("en-IN")}</b> credits · <Link className="link" href="/portal/billing/notification-credits/">Buy credits</Link>
        {!live && " · Vishwaship is switching WhatsApp on; your setting is saved."}
      </p>
      {err && <p className="tiny" role="alert" style={{ color: "var(--red, #c0392b)", margin: "4px 0 0" }}>{err}</p>}
    </section>
  );
}
