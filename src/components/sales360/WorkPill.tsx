"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { useWork } from "./work-session";
import "@/styles/work-pill.css";

const POS = "s3-work-pill";
type At = { x: number; y: number };

/** The running work as a small green window on every other screen (owner 2026-12-26): drag it anywhere, tap it to go back to the same lead. */
function Pill({ uid }: { uid: string }) {
  const w = useWork(uid), path = usePathname() ?? "", working = useSearchParams()?.get("work") === "1";
  const onWork = working && (path.includes("/sales360/simple") || /^\/(portal\/crm|client-crm)\/?$/.test(path));
  const router = useRouter();
  const el = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<At | null>(null);
  const drag = useRef<{ dx: number; dy: number; sx: number; sy: number; moved: boolean } | null>(null);
  const skipTap = useRef(false);
  const show = !!w && !w.paused && !onWork;
  /** Always fully on the screen. */
  const fit = (p: At): At => {
    const b = el.current?.getBoundingClientRect();
    return { x: Math.max(6, Math.min(window.innerWidth - (b?.width ?? 200) - 6, p.x)), y: Math.max(6, Math.min(window.innerHeight - (b?.height ?? 56) - 6, p.y)) };
  };
  useEffect(() => {
    if (!show) return;
    try { const p = JSON.parse(localStorage.getItem(POS) ?? "null") as At | null; if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) setPos(fit(p)); } catch { /* private mode */ }
    const on = () => setPos((p) => p && fit(p));
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, [show]);
  if (!show) return null;
  return (
    <button ref={el} type="button" className="work-pill" style={pos ? { left: pos.x, top: pos.y, right: "auto", bottom: "auto" } : undefined}
      aria-label={`Work is running: lead ${w.n} of ${w.total}, ${w.name}. Open it`}
      onPointerDown={(e) => { const b = e.currentTarget.getBoundingClientRect(); skipTap.current = false; drag.current = { dx: e.clientX - b.left, dy: e.clientY - b.top, sx: e.clientX, sy: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => {
        const d = drag.current; if (!d) return;
        if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 8) return; // a tap, not a drag
        d.moved = true; setPos(fit({ x: e.clientX - d.dx, y: e.clientY - d.dy }));
      }}
      onPointerUp={() => { if (drag.current?.moved) { skipTap.current = true; try { localStorage.setItem(POS, JSON.stringify(pos)); } catch { /* private mode */ } } drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onClick={() => { if (skipTap.current) { skipTap.current = false; return; } router.push(w.href); }}>
      <i aria-hidden />
      <span><b>Work running · Lead {w.n} of {w.total}</b><small>{w.name} · tap to open</small></span>
    </button>
  );
}
export function WorkPill({ uid }: { uid: string }) { return <Suspense fallback={null}><Pill uid={uid} /></Suspense>; }
