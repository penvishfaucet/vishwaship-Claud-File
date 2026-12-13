"use client";
import "@/styles/christmas.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

/** Snowflakes with fixed random-looking values (same on every render, no hydration mismatch). */
function flakes(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const r = (k: number) => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
    return { left: `${(r(1) * 100).toFixed(2)}%`, size: 3 + Math.round(r(2) * 6), dur: `${(6 + r(3) * 8).toFixed(1)}s`, delay: `-${(r(4) * 14).toFixed(1)}s`, drift: `${Math.round(r(5) * 60 - 30)}px`, op: (0.5 + r(6) * 0.5).toFixed(2) };
  });
}

function Snow({ n }: { n: number }) {
  const list = useMemo(() => flakes(n), [n]);
  return (
    <div className="xm-snow" aria-hidden>
      {list.map((f, i) => (
        <i key={i} style={{ left: f.left, width: f.size, height: f.size, opacity: Number(f.op), animationDuration: f.dur, animationDelay: f.delay, ["--drift" as string]: f.drift }} />
      ))}
    </div>
  );
}

/** Santa on his sleigh with two reindeer (Rudolph in front). Drawn here, no outside images. */
function Sleigh() {
  return (
    <svg className="xm-sleigh-svg" viewBox="0 0 420 140" aria-hidden>
      {/* reins */}
      <path d="M150 78 Q205 60 250 66 Q300 58 330 52" stroke="#C9A227" strokeWidth="2" fill="none" />
      {/* reindeer 1 (back) */}
      <g className="xm-deer xm-deer-b">
        <ellipse cx="250" cy="72" rx="26" ry="11" fill="#8B5A2B" />
        <path d="M232 80 l-8 18 M240 82 l-3 19 M262 82 l5 18 M268 79 l12 15" stroke="#6B421F" strokeWidth="4" strokeLinecap="round" />
        <path d="M272 66 q10 -14 16 -12" stroke="#8B5A2B" strokeWidth="9" strokeLinecap="round" fill="none" />
        <ellipse cx="292" cy="52" rx="10" ry="7" fill="#8B5A2B" />
        <path d="M288 46 l-4 -12 l-5 -2 M284 36 l4 -6 M294 45 l3 -12 l6 -3 M297 35 l-2 -7" stroke="#5A3A1A" strokeWidth="2.5" strokeLinecap="round" fill="none" />
        <circle cx="301" cy="54" r="3" fill="#3A2410" />
        <circle cx="293" cy="50" r="1.5" fill="#111" />
        <path d="M226 70 q-8 -4 -10 2" stroke="#8B5A2B" strokeWidth="4" fill="none" />
      </g>
      {/* reindeer 2 (Rudolph, front) */}
      <g className="xm-deer xm-deer-f">
        <ellipse cx="335" cy="58" rx="26" ry="11" fill="#9A6532" />
        <path d="M317 66 l-8 18 M325 68 l-3 19 M347 68 l5 18 M353 65 l12 15" stroke="#6B421F" strokeWidth="4" strokeLinecap="round" />
        <path d="M357 52 q10 -14 16 -12" stroke="#9A6532" strokeWidth="9" strokeLinecap="round" fill="none" />
        <ellipse cx="377" cy="38" rx="10" ry="7" fill="#9A6532" />
        <path d="M373 32 l-4 -12 l-5 -2 M369 22 l4 -6 M379 31 l3 -12 l6 -3 M382 21 l-2 -7" stroke="#5A3A1A" strokeWidth="2.5" strokeLinecap="round" fill="none" />
        <circle className="xm-nose" cx="387" cy="40" r="4" fill="#FF2D2D" />
        <circle cx="378" cy="36" r="1.5" fill="#111" />
        <path d="M311 56 q-8 -4 -10 2" stroke="#9A6532" strokeWidth="4" fill="none" />
        <path d="M322 54 h26" stroke="#C9A227" strokeWidth="3" />
      </g>
      {/* gift sack */}
      <path d="M38 70 q-6 -34 22 -40 q26 4 20 40 z" fill="#7A4E2D" />
      <path d="M52 32 l6 -8 l6 8" stroke="#5A3A1A" strokeWidth="3" fill="none" />
      <rect x="46" y="44" width="12" height="12" rx="2" fill="#1FA34A" /><rect x="60" y="40" width="12" height="12" rx="2" fill="#E5540C" />
      {/* Santa */}
      <g className="xm-santa">
        <path d="M86 78 q0 -34 24 -34 q24 0 24 34 z" fill="#D7261E" />
        <rect x="86" y="66" width="48" height="6" fill="#222" /><rect x="106" y="65" width="9" height="8" rx="1" fill="#E8C547" />
        <circle cx="110" cy="38" r="12" fill="#F6C9A6" />
        <path d="M98 40 q12 24 24 0 q-2 10 -12 12 q-10 -2 -12 -12z" fill="#fff" />
        <path d="M97 33 q13 -24 30 -6 q6 10 14 6" stroke="none" fill="#D7261E" />
        <rect x="96" y="30" width="30" height="6" rx="3" fill="#fff" />
        <circle cx="142" cy="33" r="4.5" fill="#fff" />
        <circle cx="106" cy="38" r="1.4" fill="#222" /><circle cx="114" cy="38" r="1.4" fill="#222" />
        <path className="xm-wave" d="M130 52 q14 -6 18 -20" stroke="#D7261E" strokeWidth="8" strokeLinecap="round" fill="none" />
        <circle className="xm-wave" cx="149" cy="30" r="5" fill="#fff" />
      </g>
      {/* sleigh body */}
      <path d="M24 72 h138 q10 0 10 -12 l0 -6 q12 2 12 14 q0 32 -40 32 h-104 q-20 0 -20 -16 z" fill="#B3141B" />
      <path d="M30 80 h120" stroke="#E8C547" strokeWidth="3" />
      {/* runner */}
      <path d="M20 112 h150 q22 0 26 -18" stroke="#E8C547" strokeWidth="5" fill="none" strokeLinecap="round" />
      <path d="M50 104 v8 M120 104 v8" stroke="#E8C547" strokeWidth="4" />
    </svg>
  );
}

/**
 * Christmas greeting for the customer portal.
 * - Once per login: a full-screen scene (night sky, snow, Santa's sleigh flying across, "Merry Christmas" banner).
 * - Every page in the season: a slim festive strip at the top (can be closed for this login).
 * `sessionKey` changes with every login, so the big scene shows again after each new login.
 */
export function ChristmasGreeting({ name, sessionKey, showScene }: { name: string; sessionKey: string; showScene: boolean }) {
  const [scene, setScene] = useState(false);
  const [strip, setStrip] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const sceneKey = `vs:xmas26:scene:${sessionKey}`;
  const stripKey = `vs:xmas26:strip:${sessionKey}`;

  useEffect(() => {
    let seenScene = false, hidStrip = false;
    try { seenScene = localStorage.getItem(sceneKey) === "1"; hidStrip = localStorage.getItem(stripKey) === "1"; } catch { /* storage blocked */ }
    setStrip(!hidStrip);
    if (showScene && !seenScene) {
      setScene(true);
      const t = setTimeout(() => closeScene(), 12000); // closes by itself
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneKey, stripKey, showScene]);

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
        <div className="xm-strip" role="status">
          <Snow n={18} />
          <span className="xm-strip-tree" aria-hidden>🎄</span>
          <span className="xm-strip-txt"><b>Merry Christmas{first ? `, ${first}` : ""}!</b> Vishwaship parivaar ki taraf se aapko aur aapke parivaar ko Christmas ki dher saari shubhkamnayein 🎁</span>
          <span className="xm-strip-sleigh" aria-hidden>🛷🦌</span>
          <button type="button" className="xm-strip-x" aria-label="Close Christmas greeting" onClick={closeStrip}><X size={16} /></button>
        </div>
      )}
      {scene && (
        <div className="xm-scene" role="dialog" aria-modal="true" aria-labelledby="xm-h" tabIndex={-1} ref={ref} onClick={closeScene}>
          <div className="xm-stars" aria-hidden />
          <div className="xm-moon" aria-hidden />
          <Snow n={70} />
          <div className="xm-fly" aria-hidden><div className="xm-bob"><Sleigh /></div></div>
          <div className="xm-hills" aria-hidden>
            <span className="xm-tree xm-t1">🎄</span><span className="xm-tree xm-t2">🎄</span><span className="xm-tree xm-t3">🎄</span><span className="xm-house">🏠</span><span className="xm-man">⛄</span>
          </div>
          <div className="xm-card" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="xm-x" aria-label="Close" onClick={closeScene}><X size={18} /></button>
            <div className="xm-bells" aria-hidden>🔔✨🔔</div>
            <h2 id="xm-h" className="xm-title">Merry Christmas</h2>
            <p className="xm-sub">{first ? <>Dear <b>{first}</b>, </> : null}Vishwaship parivaar ki taraf se aapko Christmas aur aane wale Naye Saal ki hardik shubhkamnayein!</p>
            <p className="xm-sub2">Aapka har parcel samay par pahunche aur business khoob tarakki kare. 🎁</p>
            <button type="button" className="btn btn-orange xm-btn" onClick={closeScene}>Thank you! 🎅</button>
          </div>
        </div>
      )}
    </>
  );
}
