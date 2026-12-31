"use client";
import "@/styles/newyear.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

const COLORS = ["#FFD54A", "#FF6B6B", "#4FC3F7", "#81C784", "#BA68C8", "#FF9F43", "#ffffff"];
/** fixed random-looking numbers (same on server and browser) */
const rnd = (i: number, k: number) => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;

function Confetti({ n, small }: { n: number; small?: boolean }) {
  const list = useMemo(() => Array.from({ length: n }, (_, i) => ({
    left: `${(rnd(i, 1) * 100).toFixed(2)}%`, w: 5 + Math.round(rnd(i, 2) * 5), h: 8 + Math.round(rnd(i, 7) * 6), color: COLORS[i % COLORS.length],
    dur: `${(5 + rnd(i, 3) * 6).toFixed(1)}s`, delay: `-${(rnd(i, 4) * 11).toFixed(1)}s`, drift: `${Math.round(rnd(i, 5) * 80 - 40)}px`, spin: `${Math.round(360 + rnd(i, 6) * 720)}deg`,
  })), [n]);
  return (
    <div className={small ? "ny-confetti ny-confetti-s" : "ny-confetti"} aria-hidden>
      {list.map((c, i) => (
        <i key={i} style={{ left: c.left, width: c.w, height: c.h, background: c.color, animationDuration: c.dur, animationDelay: c.delay, ["--drift" as string]: c.drift, ["--spin" as string]: c.spin }} />
      ))}
    </div>
  );
}

/** One firework: a rocket rises, then bursts into a ring of sparks; repeats. */
const BURSTS = [
  { x: "12%", y: "18%", c: "#FFD54A", d: "0s", s: 1 },
  { x: "82%", y: "14%", c: "#FF6B6B", d: ".7s", s: 1.15 },
  { x: "30%", y: "8%", c: "#4FC3F7", d: "1.4s", s: .85 },
  { x: "65%", y: "26%", c: "#BA68C8", d: "2.1s", s: .95 },
  { x: "48%", y: "12%", c: "#81C784", d: "2.8s", s: 1.1 },
  { x: "90%", y: "38%", c: "#FF9F43", d: "1s", s: .8 },
  { x: "6%", y: "40%", c: "#ffffff", d: "2.4s", s: .8 },
];
function Fireworks() {
  return (
    <div className="ny-fireworks" aria-hidden>
      {BURSTS.map((b, i) => (
        <div key={i} className="ny-fw" style={{ left: b.x, top: b.y, ["--c" as string]: b.c, ["--d" as string]: b.d, ["--s" as string]: b.s }}>
          <span className="ny-rocket" />
          {Array.from({ length: 16 }, (_, k) => <i key={k} style={{ ["--a" as string]: `${k * 22.5}deg` }} />)}
        </div>
      ))}
    </div>
  );
}

/** City skyline with lit windows, drawn here (no outside images). */
function Skyline() {
  const blds = [[0, 70, 60], [62, 110, 44], [108, 80, 70], [180, 140, 40], [222, 95, 64], [288, 60, 50], [340, 125, 56], [398, 85, 46], [446, 150, 36], [484, 100, 70], [556, 70, 52], [610, 130, 48], [660, 90, 66], [728, 115, 42], [772, 75, 60], [834, 140, 44], [880, 95, 70], [952, 65, 48]];
  return (
    <svg className="ny-city" viewBox="0 0 1000 160" preserveAspectRatio="xMidYMax slice" aria-hidden>
      {blds.map(([x, h, w], i) => (
        <g key={i}>
          <rect x={x} y={160 - h} width={w} height={h} fill={i % 2 ? "#0E1A3A" : "#13224A"} />
          {Array.from({ length: Math.floor((h - 14) / 16) }, (_, r) => Array.from({ length: Math.floor((w - 8) / 12) }, (_, c) => (
            rnd(i * 31 + r, c + 3) > 0.45 ? <rect key={`${r}-${c}`} className={rnd(i + r, c) > 0.85 ? "ny-win ny-win-blink" : "ny-win"} x={x + 6 + c * 12} y={160 - h + 10 + r * 16} width="6" height="8" /> : null
          )))}
        </g>
      ))}
      {/* a little Vishwaship delivery van on the road */}
      <g className="ny-van">
        <rect x="0" y="138" width="44" height="18" rx="3" fill="#E5540C" />
        <path d="M44 142 h10 l6 8 v6 h-16z" fill="#C44508" />
        <rect x="47" y="144" width="7" height="5" fill="#BFE3FF" />
        <circle cx="12" cy="157" r="4" fill="#222" /><circle cx="48" cy="157" r="4" fill="#222" />
        <rect x="6" y="143" width="30" height="3" rx="1" fill="#fff" opacity=".85" />
      </g>
    </svg>
  );
}

/**
 * New Year greeting for the customer portal (same pattern as ChristmasGreeting).
 * - Fireworks over a night city, confetti, gold "Happy New Year <year>" card: once per login in December;
 *   from 1 January once per customer, on the first visit of the year, also for those still signed in from December.
 * - Every page in the season: a slim festive strip at the top (can be closed for this login).
 */
export function NewYearGreeting({ name, sessionKey, userKey, showScene, year, firstLogin, showStrip }: { name: string; sessionKey: string; userKey: string; showScene: boolean; year: number; firstLogin: boolean; showStrip: boolean }) {
  const [scene, setScene] = useState(false);
  const [strip, setStrip] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const sceneKey = firstLogin ? `vs:ny${year}:first:${userKey}` : `vs:ny${year}:scene:${sessionKey}`;
  const stripKey = `vs:ny${year}:strip:${sessionKey}`;

  useEffect(() => {
    let seenScene = false, hidStrip = false;
    try { seenScene = localStorage.getItem(sceneKey) === "1"; hidStrip = localStorage.getItem(stripKey) === "1"; } catch { /* storage blocked */ }
    setStrip(showStrip && !hidStrip);
    if (showScene && !seenScene) {
      setScene(true);
      const t = setTimeout(() => closeScene(), 12000); // closes by itself
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey, stripKey, showScene, showStrip]);

  useEffect(() => {
    if (!scene) return;
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") closeScene(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  function closeScene() {
    setScene(false);
    try { localStorage.setItem(sceneKey, "1"); } catch { /* ignore */ }
  }
  function closeStrip() {
    setStrip(false);
    try { localStorage.setItem(stripKey, "1"); } catch { /* ignore */ }
  }
  const first = (name || "").trim().split(/\s+/)[0];

  return (
    <>
      {strip && (
        <div className="ny-strip" role="status">
          <Confetti n={16} small />
          <span className="ny-strip-ico" aria-hidden>🎆</span>
          <span className="ny-strip-txt"><b>Happy New Year {year}{first ? `, ${first}` : ""}!</b> Wishing you a year of growth and success — warm wishes from the Vishwaship family 🎉</span>
          <span className="ny-strip-ico2" aria-hidden>🥳</span>
          <button type="button" className="ny-strip-x" aria-label="Close New Year greeting" onClick={closeStrip}><X size={16} /></button>
        </div>
      )}
      {scene && (
        <div className="ny-scene" role="dialog" aria-modal="true" aria-labelledby="ny-h" tabIndex={-1} ref={ref} onClick={closeScene}>
          <div className="ny-stars" aria-hidden />
          <Fireworks />
          <Confetti n={60} />
          <Skyline />
          <div className="ny-card" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="ny-x" aria-label="Close" onClick={closeScene}><X size={18} /></button>
            <div className="ny-top" aria-hidden>🎉 ✨ 🎊</div>
            {firstLogin && <div className="ny-first">Your first login of {year}</div>}
            <h2 id="ny-h" className="ny-title">Happy New Year</h2>
            <div className="ny-year" aria-label={String(year)}>
              {String(year).split("").map((ch, i) => {
                const old = String(year - 1)[i];
                // first login: the old year stands there, then its last digit rolls over to the new one
                return firstLogin && old !== ch
                  ? <span key={i} className="ny-roll" aria-hidden><i className="ny-old">{old}</i><i className="ny-new">{ch}</i></span>
                  : <span key={i} style={{ animationDelay: `${0.5 + i * 0.15}s` }}>{ch}</span>;
              })}
            </div>
            <p className="ny-sub">{first ? <>Dear <b>{first}</b>,<br /></> : null}Wishing you and your family a happy and prosperous New Year from all of us at Vishwaship!</p>
            <p className="ny-sub2">May the new year bring you more orders, on-time deliveries and new heights for your business. 🚀</p>
            <button type="button" className="btn btn-orange ny-btn" onClick={closeScene}>Thank you! 🎉</button>
          </div>
        </div>
      )}
    </>
  );
}
