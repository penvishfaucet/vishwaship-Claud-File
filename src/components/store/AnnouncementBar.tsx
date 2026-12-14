"use client";
import { ChevronLeft, ChevronRight, Copy, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type BarItem = { id: string; text: string; icon: string; ctaText: string; ctaHref: string; code: string; devices: "all" | "desktop" | "mobile" };
export type BarLook = {
  mode: "static" | "rotate" | "slide" | "marquee"; interval: number; speed: number; transitionMs: number; pauseOnHover: boolean; sticky: boolean; closable: boolean;
  style: { bg: string; color: string; font: "theme" | "heading" | "system"; size: number; weight: string; align: "left" | "center" | "right"; height: number; padX: number; border: "none" | "bottom" | "top" | "both"; borderColor: string; ctaBg: string; ctaColor: string };
};

/**
 * Store announcement bar above the header. The first announcement is rendered on the server (no layout shift); rotation,
 * sliding and scrolling start in the browser. Reduced-motion users get no automatic movement (arrows still work).
 * Closing hides the bar for this visit only (session), per store and per set of announcements.
 */
export function AnnouncementBar({ store, items, look }: { store: string; items: BarItem[]; look: BarLook }) {
  const [i, setI] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [copied, setCopied] = useState("");
  const key = `sf-ann-x:${store}:${items.map((x) => x.id).join(",")}`;
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    try { if (sessionStorage.getItem(key)) setHidden(true); } catch { /* ignore */ }
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    setReduced(!!mq?.matches);
  }, [key]);

  const n = items.length;
  const auto = (look.mode === "rotate" || look.mode === "slide") && n > 1 && !paused && !reduced;
  useEffect(() => {
    if (!auto) return;
    timer.current = setInterval(() => setI((k) => (k + 1) % n), Math.max(2, look.interval) * 1000);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [auto, n, look.interval]);

  if (hidden || !n) return null;
  const s = look.style;
  const font = s.font === "heading" ? "var(--sf-hfont)" : s.font === "system" ? "system-ui, -apple-system, Segoe UI, Roboto, sans-serif" : "var(--sf-bfont)";
  const border = `1px solid ${s.borderColor}`;
  const box: React.CSSProperties = {
    background: s.bg, color: s.color, fontFamily: font, fontSize: s.size, fontWeight: Number(s.weight), minHeight: s.height, paddingInline: s.padX,
    borderTop: s.border === "top" || s.border === "both" ? border : undefined, borderBottom: s.border === "bottom" || s.border === "both" ? border : undefined,
    ["--ann-dur" as string]: `${look.transitionMs}ms`, ["--ann-justify" as string]: s.align === "left" ? "flex-start" : s.align === "right" ? "flex-end" : "center",
  };
  const hover = look.pauseOnHover ? { onMouseEnter: () => setPaused(true), onMouseLeave: () => setPaused(false), onFocus: () => setPaused(true), onBlur: () => setPaused(false) } : {};
  const cls = `sf-ann${look.sticky ? " sticky" : ""}`;

  function copy(code: string) {
    navigator.clipboard?.writeText(code).then(() => { setCopied(code); setTimeout(() => setCopied(""), 1600); }).catch(() => {});
  }
  const Item = ({ a, hiddenFromAt = false }: { a: BarItem; hiddenFromAt?: boolean }) => (
    <span className={`sf-ann-item dev-${a.devices}`} aria-hidden={hiddenFromAt || undefined}>
      {a.icon && <span aria-hidden>{a.icon}</span>}
      <span>{a.text}</span>
      {a.code && <button type="button" className="sf-ann-code" onClick={() => copy(a.code)} tabIndex={hiddenFromAt ? -1 : 0} aria-label={`Copy code ${a.code}`}>{a.code} <Copy size={12} aria-hidden />{copied === a.code && <span className="sf-ann-copied" role="status">Copied</span>}</button>}
      {a.ctaText && a.ctaHref && <a className="sf-ann-cta" href={a.ctaHref} tabIndex={hiddenFromAt ? -1 : 0} style={{ background: s.ctaBg, color: s.ctaColor }} {...(a.ctaHref.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{a.ctaText}</a>}
    </span>
  );

  const close = look.closable && (
    <button type="button" className="sf-ann-x" aria-label="Close announcement" onClick={() => { setHidden(true); try { sessionStorage.setItem(key, "1"); } catch { /* ignore */ } }} style={{ color: s.color }}><X size={16} /></button>
  );

  if (look.mode === "marquee" && !reduced) {
    // two copies side by side scroll left forever; speed in px/s → duration from the text length
    const len = items.reduce((m, a) => m + a.text.length + a.ctaText.length + a.code.length + 12, 0);
    const dur = Math.max(8, Math.round((len * 8) / Math.max(20, look.speed)));
    return (
      <div className={cls} style={box} role="region" aria-label="Announcements" {...hover}>
        <div className={`sf-ann-marquee${paused ? " paused" : ""}`} style={{ ["--ann-marquee" as string]: `${dur}s` }}>
          <div className="sf-ann-run">{items.map((a) => <Item key={a.id} a={a} />)}</div>
          <div className="sf-ann-run" aria-hidden>{items.map((a) => <Item key={`b-${a.id}`} a={a} hiddenFromAt />)}</div>
        </div>
        {close}
      </div>
    );
  }

  // static with several items: all shown in a row (wraps on phones); rotate / slide: one at a time
  if (look.mode === "static" || n === 1 || look.mode === "marquee") {
    return (
      <div className={cls} style={box} role="region" aria-label="Announcements">
        <div className="sf-ann-static">{items.map((a) => <Item key={a.id} a={a} />)}</div>
        {close}
      </div>
    );
  }
  return (
    <div className={cls} style={box} role="region" aria-roledescription="carousel" aria-label="Announcements" {...hover}>
      <button type="button" className="sf-ann-nav" aria-label="Previous announcement" onClick={() => setI((i - 1 + n) % n)} style={{ color: s.color }}><ChevronLeft size={16} /></button>
      <div className={`sf-ann-track ${look.mode}`} aria-live={auto ? "off" : "polite"}>
        {items.map((a, k) => <div key={a.id} className={`sf-ann-slide${k === i ? " on" : ""}${k < i ? " before" : ""}`} aria-hidden={k !== i}><Item a={a} hiddenFromAt={k !== i} /></div>)}
      </div>
      <button type="button" className="sf-ann-nav" aria-label="Next announcement" onClick={() => setI((i + 1) % n)} style={{ color: s.color }}><ChevronRight size={16} /></button>
      {close}
    </div>
  );
}
