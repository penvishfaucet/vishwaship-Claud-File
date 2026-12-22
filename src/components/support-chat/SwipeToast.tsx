"use client";
import Link from "next/link";
import { X } from "lucide-react";
import { type PointerEvent, type ReactNode, useRef } from "react";

const DRAG_FROM = 6; // px — less than this is a tap
const DISMISS_AT = 40; // px — let go after this and it is gone

/**
 * A popup that goes away at once (owner 2026-12-22): tap the cross, or drag it left, right or up. The cross is NOT inside
 * the link: when it was, RouteTransition took the tap for a page change and showed its Loading card for up to 15 s.
 */
export function SwipeToast({ href, className, onClose, children }: { href: string; className: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const drag = useRef<null | { id: number; x: number; y: number; moved: boolean }>(null);

  const offset = (e: PointerEvent) => {
    const d = drag.current!;
    const dx = e.clientX - d.x;
    const dy = Math.min(0, e.clientY - d.y); // never down, over the page
    return Math.abs(dx) >= -dy ? { x: dx, y: 0 } : { x: 0, y: dy };
  };
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    delete link.current?.dataset.noTransition;
  };
  const move = (e: PointerEvent) => {
    const d = drag.current, el = box.current;
    if (!d || !el || d.id !== e.pointerId) return;
    const o = offset(e);
    const far = Math.abs(o.x) + Math.abs(o.y);
    if (!d.moved) {
      if (far < DRAG_FROM) return;
      d.moved = true;
      el.setPointerCapture(e.pointerId);
      el.style.animation = "none";
      el.style.transition = "none";
      // the click that follows a mouse drag must not open the chat or start the Loading card
      if (link.current) link.current.dataset.noTransition = "";
    }
    el.style.transform = `translate(${o.x}px,${o.y}px)`;
    el.style.opacity = String(Math.max(0.3, 1 - far / 250));
  };
  const back = () => {
    drag.current = null;
    const el = box.current;
    if (!el) return;
    el.style.transition = "transform .12s ease-out, opacity .12s ease-out";
    el.style.transform = "";
    el.style.opacity = "";
  };
  const up = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved) { drag.current = null; return; }
    const o = offset(e);
    if (Math.abs(o.x) + Math.abs(o.y) >= DISMISS_AT) { drag.current = null; onClose(); } else back();
  };

  return (
    <div ref={box} className={className} aria-live="polite" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={back}>
      <Link ref={link} href={href} className="wa-toast-go" draggable={false}
        onClick={(e) => { if (link.current?.dataset.noTransition !== undefined) { e.preventDefault(); return; } onClose(); }}>
        {children}
      </Link>
      <button type="button" className="wa-toast-x" aria-label="Dismiss" onClick={onClose}><X size={20} aria-hidden /></button>
    </div>
  );
}
