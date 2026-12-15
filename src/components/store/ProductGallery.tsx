"use client";
import { ChevronLeft, ChevronRight, ImageOff, X, ZoomIn } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { imgProps, sized } from "@/lib/store-img";

export type GalleryLook = { layout: "bottom" | "left" | "slider" | "grid" | "minimal"; fit: "contain" | "cover"; ratio: "square" | "portrait" | "landscape"; hoverZoom: boolean };
export const DEFAULT_LOOK: GalleryLook = { layout: "bottom", fit: "contain", ratio: "square", hoverZoom: true };
const RATIO = { square: "1 / 1", portrait: "4 / 5", landscape: "4 / 3" } as const;

/**
 * Product photo gallery (every store, every theme).
 *
 * Fixes of the old slider (root causes, not patches):
 *  - the slide track also had the class "main", so the PDP rule `.sf-pdp .main{overflow:hidden}` switched its
 *    scrolling off: swipe did nothing on phones, where arrows and thumbnails are hidden → buyers saw only photo 1;
 *  - photos used object-fit: cover, which cut off the edges (rings, earrings, long kurtas); the default is now contain;
 *  - the zoom view changed the photo without moving the slider, so after closing, dots and photo disagreed;
 *  - a colour's photo was found only if it was also a product photo, and React keys broke on a repeated photo.
 *
 * Swipe uses native scroll-snap (smooth, never fights vertical page scrolling). The full-screen view has arrows,
 * keyboard, swipe, pinch / wheel / double-tap zoom and drag to pan. A chosen variant swaps in its own photos.
 */
export function ProductGallery({ images, title, alts = {}, look = DEFAULT_LOOK }: { images: string[]; title: string; alts?: Record<string, string>; look?: GalleryLook }) {
  const [set, setSet] = useState(images);
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const track = useRef<HTMLDivElement>(null);
  const thumbs = useRef<HTMLDivElement>(null);
  const n = set.length;

  const scrollTo = useCallback((k: number, smooth = true) => {
    const el = track.current; if (!el) return;
    el.scrollTo({ left: k * el.clientWidth, behavior: smooth ? "smooth" : "auto" });
  }, []);
  const go = useCallback((k: number, smooth = true) => {
    if (!n) return;
    const m = ((k % n) + n) % n;
    setI(m); scrollTo(m, smooth);
  }, [n, scrollTo]);

  // the slide in view decides the dot / thumbnail (finger swipe and arrows alike)
  useEffect(() => {
    const el = track.current; if (!el) return;
    let raf = 0;
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { const k = Math.round(el.scrollLeft / Math.max(1, el.clientWidth)); if (k >= 0 && k < n) setI(k); }); };
    el.addEventListener("scroll", on, { passive: true });
    // keep the same photo in view when the width changes (rotate phone, resize window)
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => el.scrollTo({ left: Math.round(el.scrollLeft / Math.max(1, el.clientWidth)) * el.clientWidth })) : null;
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", on); cancelAnimationFrame(raf); ro?.disconnect(); };
  }, [n]);

  // active thumbnail stays visible in a long strip
  useEffect(() => { thumbs.current?.querySelector<HTMLElement>(`[data-k="${i}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [i]);

  // a chosen colour / design: its own photos (or its one photo), else back to the product photos; start at the first
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ images?: string[] | null; image?: string | null }>).detail ?? {};
      if (d.images?.length) { setSet(d.images); setI(0); requestAnimationFrame(() => scrollTo(0, false)); return; }
      setSet(images);
      const k = d.image ? images.indexOf(d.image) : 0;
      requestAnimationFrame(() => { setI(Math.max(0, k)); scrollTo(Math.max(0, k), false); });
    };
    window.addEventListener("sf-variant-gallery", on);
    return () => window.removeEventListener("sf-variant-gallery", on);
  }, [images, scrollTo]);

  const close = useCallback((k: number) => { setOpen(false); setI(k); requestAnimationFrame(() => scrollTo(k, false)); }, [scrollTo]);

  if (!n) return <div className="sf-gal sf-gal-empty" style={{ aspectRatio: RATIO[look.ratio] }}><ImageOff size={28} aria-hidden /><span className="sf-note">No photo yet</span></div>;
  const alt = (src: string, k: number) => alts[src] || (k === 0 ? title : `${title}, photo ${k + 1}`);
  const img = (src: string, k: number, cls = "") => broken[src]
    ? <span className={`sf-gal-broken ${cls}`} role="img" aria-label={alt(src, k)}><ImageOff size={24} aria-hidden /></span>
    : <img className={cls} {...imgProps(src, [384, 640, 1080], "(max-width: 760px) 100vw, 600px")} alt={alt(src, k)} loading={k === 0 ? "eager" : "lazy"} fetchPriority={k === 0 ? "high" : undefined} decoding="async" draggable={false}
        onError={() => setBroken((b) => ({ ...b, [src]: true }))} />;
  const style = { "--gal-ratio": RATIO[look.ratio], "--gal-fit": look.fit } as React.CSSProperties;

  return (
    <div className={`sf-gal lay-${look.layout}`} style={style}
      onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); go(i + 1); } if (e.key === "ArrowLeft") { e.preventDefault(); go(i - 1); } }}>
      {look.layout === "grid" && n > 1 && (
        <div className="sf-gal-grid" aria-label={`${title} photos`}>
          {set.map((src, k) => <button key={`${k}-${src}`} type="button" className="sf-gal-cell" onClick={() => { setI(k); setOpen(true); }} aria-label={`Open photo ${k + 1} of ${n}`}>{img(src, k)}</button>)}
        </div>
      )}
      <div className="sf-gal-box">
        <div className="sf-gal-track" ref={track} role="region" aria-roledescription="carousel" aria-label={`${title} photos`} tabIndex={0}>
          {set.map((src, k) => (
            <div key={`${k}-${src}`} className="sf-gal-slide" role="group" aria-roledescription="slide" aria-label={`${k + 1} of ${n}`}>
              <HoverZoom enabled={look.hoverZoom} onOpen={() => { setI(k); setOpen(true); }} label={`Open photo ${k + 1} of ${n} full screen`}>{img(src, k, "sf-gal-img")}</HoverZoom>
            </div>
          ))}
        </div>
        <span className="sf-gal-zoomhint" aria-hidden><ZoomIn size={16} /></span>
        {n > 1 && <>
          <button type="button" className="sf-gal-arrow l" onClick={() => go(i - 1)} aria-label="Previous photo"><ChevronLeft size={20} /></button>
          <button type="button" className="sf-gal-arrow r" onClick={() => go(i + 1)} aria-label="Next photo"><ChevronRight size={20} /></button>
          <div className="sf-gal-dots" aria-hidden>{set.map((_, k) => <span key={k} className={k === i ? "on" : ""} />)}</div>
          <span className="sf-gal-count" aria-live="polite">{i + 1} / {n}</span>
        </>}
      </div>
      {n > 1 && look.layout !== "slider" && look.layout !== "minimal" && (
        <div className="sf-thumbs" ref={thumbs} role="tablist" aria-label="Photos">
          {set.map((src, k) => (
            <button key={`${k}-${src}`} data-k={k} type="button" role="tab" className={k === i ? "on" : ""} onClick={() => go(k)} aria-label={`Show photo ${k + 1}`} aria-selected={k === i}>
              {broken[src] ? <ImageOff size={16} aria-hidden /> : <img src={sized(src, 256)} alt="" loading="lazy" decoding="async" draggable={false} />}
            </button>
          ))}
        </div>
      )}
      {open && <Lightbox images={set} start={i} title={title} alt={alt} onClose={close} />}
    </div>
  );
}

/** Desktop: the photo follows the mouse at 2× (precise pointers only). Click opens the full-screen view. */
function HoverZoom({ enabled, onOpen, label, children }: { enabled: boolean; onOpen: () => void; label: string; children: React.ReactNode }) {
  const [z, setZ] = useState<{ x: number; y: number } | null>(null);
  const fine = useRef(false);
  useEffect(() => { fine.current = !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches; }, []);
  return (
    <button type="button" className={`sf-gal-zoom${z ? " on" : ""}`} onClick={onOpen} aria-label={label}
      onMouseMove={(e) => { if (!enabled || !fine.current) return; const r = e.currentTarget.getBoundingClientRect(); setZ({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }); }}
      onMouseLeave={() => setZ(null)} style={z ? ({ "--zx": `${z.x}%`, "--zy": `${z.y}%` } as React.CSSProperties) : undefined}>
      {children}
    </button>
  );
}

/** Full-screen view: arrows, keys, swipe; pinch / wheel / double-tap to zoom, drag to pan; Esc or ✕ closes. */
function Lightbox({ images, start, title, alt, onClose }: { images: string[]; start: number; title: string; alt: (s: string, k: number) => string; onClose: (k: number) => void }) {
  const [k, setK] = useState(start);
  const [z, setZ] = useState({ s: 1, x: 0, y: 0 });
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ d0: number; s0: number; x0: number; y0: number; px: number; py: number; moved: boolean; t: number } | null>(null);
  const lastTap = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const n = images.length;
  const nav = useCallback((d: number) => { setK((v) => (v + d + n) % n); setZ({ s: 1, x: 0, y: 0 }); }, [n]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(k); if (e.key === "ArrowRight") nav(1); if (e.key === "ArrowLeft") nav(-1); };
    window.addEventListener("keydown", key);
    const prev = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", key); document.body.style.overflow = prev; };
  }, [k, nav, onClose]);
  // focus the dialog for screen readers / keyboard
  useEffect(() => { box.current?.focus(); }, []);

  const clamp = (s: number) => Math.min(4, Math.max(1, s));
  const dist = () => { const p = [...pts.current.values()]; return p.length < 2 ? 0 : Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };
  function down(e: React.PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gesture.current = { d0: dist(), s0: z.s, x0: z.x, y0: z.y, px: e.clientX, py: e.clientY, moved: false, t: Date.now() };
  }
  function move(e: React.PointerEvent) {
    if (!pts.current.has(e.pointerId) || !gesture.current) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (pts.current.size >= 2 && g.d0 > 0) { g.moved = true; const s = clamp(g.s0 * (dist() / g.d0)); setZ((v) => ({ ...v, s, ...(s === 1 ? { x: 0, y: 0 } : {}) })); return; }
    const dx = e.clientX - g.px, dy = e.clientY - g.py;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true;
    if (z.s > 1) setZ((v) => ({ ...v, x: g.x0 + dx, y: g.y0 + dy }));
  }
  function up(e: React.PointerEvent) {
    const g = gesture.current;
    const wasPinch = pts.current.size >= 2;
    pts.current.delete(e.pointerId);
    if (!g || wasPinch) { if (pts.current.size === 0) gesture.current = null; return; }
    const dx = e.clientX - g.px;
    if (z.s === 1 && Math.abs(dx) > 50 && Date.now() - g.t < 800) nav(dx < 0 ? 1 : -1); // swipe
    else if (!g.moved) {
      const now = Date.now();
      if (now - lastTap.current < 300) { setZ((v) => (v.s > 1 ? { s: 1, x: 0, y: 0 } : { s: 2.5, x: 0, y: 0 })); lastTap.current = 0; } // double tap
      else lastTap.current = now;
    }
    gesture.current = null;
  }

  return (
    <div className="sf-zoom" role="dialog" aria-modal="true" aria-label={`${title}, photo ${k + 1} of ${n}`} tabIndex={-1} ref={box}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(k); }}>
      <div className="sf-zoom-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onWheel={(e) => setZ((v) => { const s = clamp(v.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); return s === 1 ? { s, x: 0, y: 0 } : { ...v, s }; })}
        onDoubleClick={() => setZ((v) => (v.s > 1 ? { s: 1, x: 0, y: 0 } : { s: 2.5, x: 0, y: 0 }))}>
        <img src={sized(images[k], 1920)} alt={alt(images[k], k)} draggable={false} style={{ transform: `translate(${z.x}px, ${z.y}px) scale(${z.s})`, cursor: z.s > 1 ? "grab" : "zoom-in" }} />
      </div>
      <button type="button" className="sf-zoom-x" onClick={() => onClose(k)} aria-label="Close"><X size={22} /></button>
      {n > 1 && <>
        <button type="button" className="sf-gal-arrow l" onClick={() => nav(-1)} aria-label="Previous photo"><ChevronLeft size={24} /></button>
        <button type="button" className="sf-gal-arrow r" onClick={() => nav(1)} aria-label="Next photo"><ChevronRight size={24} /></button>
        <span className="sf-zoom-count">{k + 1} / {n}</span>
      </>}
      <span className="sf-zoom-tip">{z.s > 1 ? "Drag to move · double-tap to zoom out" : "Pinch or double-tap to zoom"}</span>
    </div>
  );
}
