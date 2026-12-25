"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** An open tracking page stays live: read again every 2 minutes and when the visitor comes back to the tab. */
export function LiveRefresh({ everySec = 120 }: { everySec?: number }) {
  const router = useRouter();
  useEffect(() => {
    let last = Date.now();
    const go = () => { if (document.visibilityState !== "visible" || Date.now() - last < 60_000) return; last = Date.now(); router.refresh(); };
    const t = setInterval(go, everySec * 1000);
    document.addEventListener("visibilitychange", go);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", go); };
  }, [router, everySec]);
  return null;
}
