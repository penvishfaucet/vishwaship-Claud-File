"use client";
import { type FocusEvent, useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";

/**
 * The animated parcel (owner 2026-12-24), shown wherever a box size is typed: every rate calculator and the booking.
 * It takes the shape of the size typed, marks the side whose field is in use, and with no size yet shows
 * length → breadth → height one after the other. Sizes come in as cm; `unit` is only what the labels say.
 */
export type Dim = "l" | "b" | "h";
type Sizes = Record<Dim, number>;
const DIMS: Dim[] = ["l", "b", "h"];
const HOW: Record<Dim, [string, string]> = {
  l: ["Length", "the longest side of the base"],
  b: ["Breadth", "the shorter side of the base"],
  h: ["Height", "from the floor to the top of the closed box"],
};
const EXAMPLE: Sizes = { l: 1, b: 0.8, h: 0.62 };

/** Which box and side is being typed: put `bind` around the fields and data-dim="<box>:<l|b|h>" (or "<box>:") on each. */
export function useDimFocus() {
  const [at, setAt] = useState<{ box: number; dim: Dim | null }>({ box: 0, dim: null });
  return {
    ...at,
    bind: {
      onFocus: (e: FocusEvent<HTMLElement>) => {
        const d = (e.target as HTMLElement).dataset?.dim;
        if (!d) return;
        const [i, k] = d.split(":");
        setAt({ box: Number(i), dim: (k || null) as Dim | null });
      },
      onBlur: () => setAt((p) => (p.dim ? { ...p, dim: null } : p)),
    },
  };
}

/** Sides → drawing proportions: the biggest is 1; a very thin side stays visible. */
export function boxShape(s: Sizes): Sizes {
  const max = Math.max(s.l, s.b, s.h);
  if (!(max > 0)) return EXAMPLE;
  const r = (v: number) => (v > 0 ? Math.max(0.12, v / max) : 0.6);
  return { l: r(s.l), b: r(s.b), h: r(s.h) };
}

type P = [number, number];
const COS = 0.866, SIN = 0.5;
const at = (p: P, dx: number, dy: number): P => [p[0] + dx, p[1] + dy];
const pts = (...ps: P[]) => ps.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");

function geometry({ l, b, h }: Sizes) {
  const s = Math.min(190 / ((l + b) * COS), 160 / ((l + b) * SIN + h));
  const L: P = [-l * COS * s, -l * SIN * s], B: P = [b * COS * s, -b * SIN * s], H = -h * s;
  const F: P = [158 - (B[0] + L[0]) / 2, 104 + ((l + b) * SIN + h) * s / 2]; // the near bottom corner
  /** a point of the box: fractions along length, breadth and height from the near bottom corner */
  const q = (x: number, y: number, z: number): P => [F[0] + L[0] * x + B[0] * y, F[1] + L[1] * x + B[1] * y + H * z];
  const o = 14;
  const lines: Record<Dim, { a: P; b: P; tick: P; text: P; anchor: "start" | "middle" | "end" }> = {
    l: { a: at(q(0, 0, 0), -o * SIN, o * COS), b: at(q(1, 0, 0), -o * SIN, o * COS), tick: [-SIN * 5, COS * 5], text: at(q(0.5, 0, 0), -o * SIN - 12, o * COS + 19), anchor: "end" },
    b: { a: at(q(0, 0, 0), o * SIN, o * COS), b: at(q(0, 1, 0), o * SIN, o * COS), tick: [SIN * 5, COS * 5], text: at(q(0, 0.5, 0), o * SIN + 12, o * COS + 19), anchor: "start" },
    h: { a: at(q(0, 1, 0), o, 0), b: at(q(0, 1, 1), o, 0), tick: [5, 0], text: at(q(0, 1, 0.5), o + 10, 5), anchor: "start" },
  };
  return { q, lines };
}

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Moves the drawn shape smoothly to the wanted one. */
function useEased(want: Sizes): Sizes {
  const [cur, setCur] = useState(want);
  const now = useRef(want);
  const { l, b, h } = want;
  useEffect(() => {
    const to = { l, b, h };
    if (reduced()) { now.current = to; setCur(to); return; }
    let id = 0, last = performance.now();
    const step = (t: number) => {
      const k = 1 - Math.exp(-(t - last) / 130);
      last = t;
      const c = now.current;
      const next = { l: c.l + (l - c.l) * k, b: c.b + (b - c.b) * k, h: c.h + (h - c.h) * k };
      const there = DIMS.every((d) => Math.abs(next[d] - to[d]) < 0.003);
      now.current = there ? to : next;
      setCur(now.current);
      if (!there) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [l, b, h]);
  return cur;
}

const show = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

/** The drawing and how to measure. `typed` = the sizes in `unit`, for the labels; `cm` = the same in cm, for the shape. */
export function ParcelPicture({ cm, typed, unit = "cm", active, title }: { cm: Sizes; typed?: Sizes; unit?: string; active: Dim | null; title?: string }) {
  const shown = typed ?? cm;
  const full = DIMS.every((d) => cm[d] > 0);
  const root = useRef<HTMLDivElement>(null);
  const [tour, setTour] = useState<Dim | null>(null);
  // nobody is typing: show the three sides in turn (without a size: on and on; with one: twice, then rest)
  useEffect(() => {
    if (active || reduced()) { setTour(null); return; }
    let n = 0, timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => { clearInterval(timer); timer = undefined; };
    const next = () => {
      if (full && n >= 6) { stop(); setTour(null); return; }
      setTour(DIMS[n++ % 3]);
    };
    // runs only while the drawing is on the screen
    const io = new IntersectionObserver((es) => {
      if (!es[es.length - 1].isIntersecting) stop();
      else if (!timer) { next(); timer = setInterval(next, 1900); }
    }, { threshold: 0.3 });
    if (root.current) io.observe(root.current);
    return () => { stop(); io.disconnect(); };
  }, [active, full]);
  const on = active ?? tour;

  const want = boxShape(cm);
  // no size typed yet: the side being explained also grows a little
  const shape = useEased(on && !DIMS.some((d) => cm[d] > 0) ? { ...want, [on]: want[on] * 1.3 } : want);
  const { q, lines } = geometry(shape);

  return (
    <div className="psz" ref={root}><div className="psz-in">
      <svg viewBox="0 0 340 226" role="img" aria-label={full ? `Box ${show(shown.l)} × ${show(shown.b)} × ${show(shown.h)} ${unit}, length × breadth × height` : "A closed box: length and breadth are the sides of its base, height goes from the floor to the top"}>
        <polygon className="psz-sh" points={pts(q(-0.03, -0.03, 0), q(1.05, -0.03, 0), q(1.05, 1.05, 0), q(-0.03, 1.05, 0))} />
        <g strokeLinejoin="round">
          <polygon points={pts(q(0, 0, 0), q(1, 0, 0), q(1, 0, 1), q(0, 0, 1))} fill="#C48A4E" stroke="#A8713A" />
          <polygon points={pts(q(0, 0, 0), q(0, 1, 0), q(0, 1, 1), q(0, 0, 1))} fill="#DBA567" stroke="#A8713A" />
          <polygon points={pts(q(0, 0, 1), q(1, 0, 1), q(1, 1, 1), q(0, 1, 1))} fill="#EBC28D" stroke="#A8713A" />
          <polygon points={pts(q(0.43, 0, 1), q(0.57, 0, 1), q(0.57, 1, 1), q(0.43, 1, 1))} fill="#F6E9D3" />
          <polygon points={pts(q(0.43, 0, 1), q(0.57, 0, 1), q(0.57, 0, 0.7), q(0.43, 0, 0.7))} fill="#E3CFAE" />
          <polyline points={pts(q(0.5, 0, 1), q(0.5, 1, 1))} stroke="#C9A877" strokeWidth="1" />
        </g>
        {on && <polyline key={`e${on}`} className="psz-edge" pathLength={1} points={on === "l" ? pts(q(0, 0, 0), q(1, 0, 0)) : on === "b" ? pts(q(0, 0, 0), q(0, 1, 0)) : pts(q(0, 1, 0), q(0, 1, 1))} />}
        {DIMS.map((d) => {
          const g = lines[d], hot = on === d;
          return (
            <g key={d} className={hot ? "psz-dim on" : "psz-dim"}>
              <polyline key={hot ? "on" : "off"} className="psz-line" pathLength={1} points={pts(g.a, g.b)} />
              {[g.a, g.b].map((p, i) => <polyline key={i} points={pts(at(p, -g.tick[0], -g.tick[1]), at(p, g.tick[0], g.tick[1]))} />)}
              <text x={g.text[0].toFixed(1)} y={g.text[1].toFixed(1)} textAnchor={g.anchor}>{d.toUpperCase()} {shown[d] > 0 ? `${show(shown[d])} ${unit}` : `(${unit})`}</text>
            </g>
          );
        })}
      </svg>
      <div className={on ? "psz-how has-on" : "psz-how"}>
        <b className={title ? "psz-t box" : "psz-t"}>{title ?? "How to measure"}</b>
        <ul>{DIMS.map((d) => <li key={d} className={on === d ? "on" : ""}><i aria-hidden="true">{d.toUpperCase()}</i><span><b>{HOW[d][0]}</b>: {HOW[d][1]}</span></li>)}</ul>
        <p>Measure the packed box from outside, at its widest points.</p>
      </div>
    </div></div>
  );
}

const kgOr = (kg: number) => (kg > 0 ? `${kg.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg` : "-- kg");

/** Package, volumetric and chargeable weight of all the boxes. */
export function ParcelWeights({ actual, vol, count = 1 }: { actual: number; vol: number; count?: number }) {
  const all = count > 1 ? `, all ${count} boxes` : "";
  return (
    <div className="pwt">
      <dl aria-live="polite">
        <div className={actual > 0 && actual >= vol ? "win" : ""}><dt>Package weight<small>On the weighing scale{all}</small></dt><dd>{kgOr(actual)}</dd></div>
        <div className={vol > actual ? "win" : ""}><dt>Volumetric weight<small>L × B × H in cm ÷ 5000{all}</small></dt><dd>{kgOr(vol)}</dd></div>
        <div className="tot"><dt>Chargeable weight<small>We bill the higher of the two</small></dt><dd>{kgOr(Math.max(actual, vol))}</dd></div>
      </dl>
      <p><Info size={14} aria-hidden="true" /> Volumetric weight is calculated using a divisor of 5000. A courier may use a different one.</p>
    </div>
  );
}
