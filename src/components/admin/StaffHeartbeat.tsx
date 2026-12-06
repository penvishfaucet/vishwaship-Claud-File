"use client";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Team Live: tells the server "this person has the admin panel on screen" every minute, and whether they used the
 * mouse / keyboard / screen in the last 10 minutes. Nothing is sent while the tab is hidden or the laptop sleeps.
 */
export function StaffHeartbeat() {
  const path = usePathname();
  const lastInput = useRef(Date.now());
  const pathRef = useRef(path);
  pathRef.current = path;

  useEffect(() => {
    const touch = () => { lastInput.current = Date.now(); };
    const beat = () => {
      if (document.visibilityState !== "visible") return;
      void fetch("/api/admin/presence", {
        method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
        body: JSON.stringify({ path: pathRef.current, active: Date.now() - lastInput.current < 10 * 60_000 }),
      }).catch(() => {});
    };
    const evs = ["pointerdown", "keydown", "scroll", "touchstart", "mousemove"] as const;
    evs.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const onVis = () => { if (document.visibilityState === "visible") { touch(); beat(); } };
    document.addEventListener("visibilitychange", onVis);
    beat();
    const t = setInterval(beat, 60_000);
    return () => { clearInterval(t); evs.forEach((e) => window.removeEventListener(e, touch)); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  return null;
}
