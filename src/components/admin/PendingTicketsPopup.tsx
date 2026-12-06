"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Ticket, X } from "lucide-react";

/**
 * Admin: a corner popup while support tickets are pending, so none is missed. Closing it hides it for this browser
 * session until the number of tickets waiting for our reply grows again.
 */
export function PendingTicketsPopup({ count, waiting, oldestSince }: { count: number; waiting: number; oldestSince: string | null }) {
  const path = usePathname();
  const [hidden, setHidden] = useState(true);
  const key = "vs-tickets-popup-dismissed";
  useEffect(() => {
    const d = Number(sessionStorage.getItem(key) ?? "-1");
    setHidden(count === 0 || waiting <= d);
  }, [count, waiting]);
  if (hidden || path?.startsWith("/admin/tickets") || path?.startsWith("/admin/support-chat")) return null;
  const hours = oldestSince ? Math.floor((Date.now() - new Date(oldestSince).getTime()) / 3600_000) : 0;
  return (
    <div role="status" aria-live="polite" className="card" style={{ position: "fixed", right: 16, bottom: 16, zIndex: 60, width: 300, padding: 14, borderLeft: "4px solid #d32f2f", boxShadow: "0 8px 28px rgba(5,28,70,.18)" }}>
      <button type="button" aria-label="Hide" onClick={() => { sessionStorage.setItem(key, String(waiting)); setHidden(true); }} style={{ position: "absolute", top: 8, right: 8, background: "none", border: 0, cursor: "pointer" }}><X size={16} aria-hidden /></button>
      <p style={{ margin: "0 0 4px", fontWeight: 700, display: "flex", gap: 6, alignItems: "center" }}><Ticket size={18} aria-hidden color="#d32f2f" /> {count} ticket{count === 1 ? "" : "s"} pending</p>
      <p className="small muted" style={{ margin: "0 0 10px" }}>
        {waiting > 0 ? `${waiting} waiting for our reply` : "All answered — close them when solved"}{hours >= 1 ? ` · oldest open for ${hours >= 48 ? `${Math.floor(hours / 24)} days` : `${hours} h`}` : ""}
      </p>
      <Link href="/admin/tickets/" className="btn btn-sm btn-orange">Reply now →</Link>
    </div>
  );
}
