"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * Shown while a booked shipment has no AWB yet: asks the courier every 4 seconds for the first 2 minutes, then every
 * 20 seconds, only while the page is open and visible. Hands over the AWB, or refreshes the page once it is there.
 */
export function AwbWaiter({ orderId, onAwb }: { orderId: string; onAwb?: (awb: string) => void }) {
  const router = useRouter();
  const cb = useRef(onAwb);
  useEffect(() => { cb.current = onAwb; });
  useEffect(() => {
    let stop = false, t: ReturnType<typeof setTimeout>;
    const start = Date.now();
    const next = () => { if (!stop) t = setTimeout(ask, Date.now() - start < 120_000 ? 4_000 : 20_000); };
    async function ask() {
      if (document.visibilityState !== "visible") return next();
      try {
        const r = await fetch(`/api/portal/orders/${orderId}/awb`, { method: "POST" });
        const j = (await r.json()) as { awb?: string | null; state?: string };
        if (stop) return;
        if (r.ok && j.state !== "pending") { if (j.awb && cb.current) cb.current(j.awb); else router.refresh(); return; }
      } catch { /* network: try again */ }
      next();
    }
    t = setTimeout(ask, 1_500);
    return () => { stop = true; clearTimeout(t); };
  }, [orderId, router]);
  return <span className="small muted" role="status">Getting the AWB from the courier, it will show here by itself in a few seconds…</span>;
}
