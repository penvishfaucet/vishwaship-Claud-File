"use client";
import "@/styles/apology.css";
import "@/styles/wallet-due.css";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Wallet, X } from "lucide-react";
import { formatINR } from "@/lib/money";

export type WalletDueView = {
  duePaise: number; rechargeRupees: number; deadline: string; over: boolean; spell: string;
  held: Array<{ id: string; orderNumber: string; totalPaise: number | null }>;
  moving: Array<{ orderId: string; orderNumber: string; awb: string | null; courier: string; status: string; city: string }>;
};

const AGAIN_AFTER_MS = 3 * 3600_000;
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const word = (s: string) => { const t = s === "ndr" ? "delivery attempt failed" : s.replace(/_/g, " "); return t[0].toUpperCase() + t.slice(1); };

/**
 * Owner 2026-12-26: only while the wallet is below zero — add money, which orders are on hold, which parcels are on the way,
 * and until when to recharge. Shown on the first page, then again after 3 hours; the banner stays on every page.
 */
export function WalletDuePopup({ v }: { v: WalletDueView }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null), head = useRef<HTMLHeadingElement>(null);
  const router = useRouter();
  const key = `vs:wallet-due:${v.spell}`;
  useEffect(() => {
    // never over the page where the money is being added
    if (location.pathname.startsWith("/portal/recharge")) return;
    let last = 0;
    try { last = Number(localStorage.getItem(key)) || 0; } catch { /* storage blocked: show it */ }
    if (Date.now() - last < AGAIN_AFTER_MS) return;
    const t = setTimeout(() => { setOpen(true); try { localStorage.setItem(key, String(Date.now())); } catch { /* ignore */ } }, 500);
    return () => clearTimeout(t);
  }, [key]);
  useEffect(() => {
    if (!open || !ref.current || ref.current.open) return;
    ref.current.showModal();
    head.current?.focus();
  }, [open]);
  if (!open) return null;
  const close = () => ref.current?.close();
  const amount = Math.max(1, v.rechargeRupees);
  const n = v.moving.length;
  return (
    <dialog ref={ref} className="apo wdue" aria-labelledby="wdue-h" onClose={() => setOpen(false)}>
      <button type="button" className="apo-x" aria-label="Close" onClick={close}><X size={20} /></button>
      <div className="apo-body">
        <h2 id="wdue-h" tabIndex={-1} ref={head}>Please add money to your wallet</h2>
        <p className="wdue-amt">−{formatINR(v.duePaise)}</p>
        <p>Your wallet is below zero because of a weight difference or other courier charges. New shipments cannot be booked until it is ₹0 or more.</p>
        {v.held.length > 0 && <>
          <h3>On hold: {v.held.length} order{v.held.length === 1 ? "" : "s"} not picked up yet</h3>
          <ul>{v.held.map((h) => <li key={h.id}><b>{h.orderNumber}</b><span>{h.totalPaise ? formatINR(h.totalPaise) : ""}</span></li>)}</ul>
        </>}
        {n > 0 && <>
          <h3>On the way: {n} shipment{n === 1 ? "" : "s"}</h3>
          <ul>{v.moving.map((m) => <li key={m.orderId}><span><b>{m.awb ?? m.orderNumber}</b>{m.courier}{m.city ? ` to ${m.city}` : ""}</span><span>{word(m.status)}</span></li>)}</ul>
        </>}
        <p className="wdue-time" role="status">
          {v.over ? <>The time limit ended on <b>{when(v.deadline)}</b>. {n > 0 ? "Your shipments on the way may now be put on hold. " : ""}Please recharge now.</>
            : <>Please recharge by <b>{when(v.deadline)}</b>.{n > 0 && " After that, your shipments on the way may be put on hold."}</>}
        </p>
        <div className="apo-btns">
          <button type="button" className="btn btn-orange" onClick={() => { close(); router.push(`/portal/recharge/?amount=${amount}`); }}><Wallet size={16} /> Recharge ₹{amount.toLocaleString("en-IN")}</button>
          <button type="button" className="btn btn-outline" onClick={close}>Later</button>
        </div>
      </div>
    </dialog>
  );
}
