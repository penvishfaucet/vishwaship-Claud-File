"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertTriangle, PackageCheck, Wallet } from "lucide-react";
import { bookingFetch } from "@/lib/booking-fetch";
import { formatINR } from "@/lib/money";

export type WalletHoldView = {
  blocked: boolean; balancePaise: number; duePaise: number; rechargeRupees: number; message: string | null;
  held: Array<{ id: string; orderNumber: string; totalPaise: number | null; cancelledAwb?: string | null; cancelled?: boolean }>;
};

/**
 * Owner 2026-12-13: wallet below zero → new shipments are on hold. Shown on every portal page (dashboard and booking
 * screens): why, how much to pay (Recharge prefilled), the held orders, and "Book held orders" once the wallet is ≥ ₹0.
 */
export function WalletHoldBanner({ v }: { v: WalletHoldView }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; lines?: string[] } | null>(null);
  const router = useRouter();
  const recharge = `/portal/recharge/?amount=${Math.max(1, v.rechargeRupees)}`;
  async function bookAll() {
    setBusy(true); setMsg(null);
    const r = await bookingFetch("/api/portal/orders/held/book", { method: "POST" });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    const lines = (j.results ?? []).map((x: { orderNumber: string; message: string }) => `${x.orderNumber}: ${x.message}`);
    setMsg({ ok: r.ok, text: j.message ?? j.error?.message ?? "Could not book the held orders", lines });
    router.refresh();
  }
  const list = v.held.slice(0, 8);
  const cancelled = v.held.filter((h) => h.cancelled);
  return (
    <div className={`card mb12 ${v.blocked ? "bl-red" : "bl-green"}`} role="alert" style={{ padding: "12px 16px" }}>
      {v.blocked ? (
        <div className="row wrap between" style={{ gap: 10 }}>
          <span className="row" style={{ gap: 8, alignItems: "flex-start" }}>
            <AlertTriangle size={20} color="var(--red)" aria-hidden style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              <b>Wallet negative: −{formatINR(v.duePaise)}. New shipments are on hold.</b>
              <span className="small" style={{ display: "block" }}>
                Your wallet went below zero because of a weight discrepancy / charges. Recharge at least <b>{formatINR(v.duePaise)}</b> to book new shipments
                {v.held.length > 0 && <> — recharge <b>₹{v.rechargeRupees.toLocaleString("en-IN")}</b> to also book your {v.held.length} held order(s)</>}.
                Shipments already picked up are not affected.
              </span>
            </span>
          </span>
          <Link className="btn btn-orange btn-sm" href={recharge}><Wallet size={15} /> Recharge ₹{Math.max(1, v.rechargeRupees).toLocaleString("en-IN")}</Link>
        </div>
      ) : (
        <div className="row wrap between" style={{ gap: 10 }}>
          <span className="row" style={{ gap: 8 }}>
            <PackageCheck size={20} color="var(--green)" aria-hidden />
            <span><b>Wallet recharged.</b> <span className="small">{v.held.length} order(s) were held while your wallet was negative. Book them now.</span></span>
          </span>
          <button type="button" className="btn btn-orange btn-sm" disabled={busy} onClick={bookAll}>{busy ? "Booking…" : `Book held orders (${v.held.length})`}</button>
        </div>
      )}
      {cancelled.length > 0 && (
        <div className="small" style={{ marginTop: 6 }}>
          <b>Cancelled: wallet was negative — recharge and book again.</b> {cancelled.length} booked shipment(s) not picked up yet were cancelled with the courier and their charge was refunded to your wallet to cover the dues
          ({cancelled.slice(0, 6).map((h) => h.cancelledAwb ? `AWB ${h.cancelledAwb}` : h.orderNumber).join(", ")}{cancelled.length > 6 ? "…" : ""}).
        </div>
      )}
      {list.length > 0 && (
        <div className="small muted" style={{ marginTop: 6 }}>
          On hold: {list.map((h, i) => <span key={h.id}>{i ? ", " : ""}<Link className="link-navy" href={`/portal/orders/${h.id}/`}>{h.orderNumber}</Link>{h.totalPaise ? ` (${formatINR(h.totalPaise)})` : ""}{h.cancelled ? " · cancelled" : ""}</span>)}
          {v.held.length > list.length && ` and ${v.held.length - list.length} more`}
        </div>
      )}
      {msg && (
        <div className={`small ${msg.ok ? "t-credit" : "t-debit"}`} role="status" style={{ marginTop: 6 }}>
          <b>{msg.text}</b>{msg.lines?.map((l) => <div key={l}>{l}</div>)}
        </div>
      )}
    </div>
  );
}
