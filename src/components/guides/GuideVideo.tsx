"use client";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChannelGuide, GuideStep } from "@/lib/channel-guides";

const STEP_MS = 7000;

/** Animated walkthrough ("video") of a channel guide: mock app window, highlighted button, Hindi captions, optional voice. */
export function GuideVideo({ guide, method = 0, autoPlay = false }: { guide: ChannelGuide; method?: number; autoPlay?: boolean }) {
  const steps = guide.methods[method]?.steps ?? [];
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(autoPlay);
  const [voice, setVoice] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const tick = useRef<number | null>(null);
  const done = i >= steps.length - 1 && elapsed >= STEP_MS;

  useEffect(() => { setI(0); setElapsed(0); }, [guide.key, method]);

  const speak = useCallback((s?: GuideStep) => {
    if (!voice || !s || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(s.hi);
      u.lang = "hi-IN"; u.rate = 0.95;
      const v = window.speechSynthesis.getVoices().find((x) => x.lang?.toLowerCase().startsWith("hi"));
      if (v) u.voice = v;
      window.speechSynthesis.speak(u);
    } catch { /* voice is optional */ }
  }, [voice]);

  useEffect(() => { if (playing) speak(steps[i]); }, [i, playing, speak, steps]);
  useEffect(() => () => { try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } }, []);

  useEffect(() => {
    if (!playing) return;
    const start = Date.now() - elapsed;
    tick.current = window.setInterval(() => {
      const e = Date.now() - start;
      if (e >= STEP_MS) {
        if (i < steps.length - 1) { setI((x) => x + 1); setElapsed(0); }
        else { setElapsed(STEP_MS); setPlaying(false); }
      } else setElapsed(e);
    }, 100);
    return () => { if (tick.current) window.clearInterval(tick.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, i, steps.length]);

  const go = (n: number) => { setI(Math.max(0, Math.min(steps.length - 1, n))); setElapsed(0); };
  const s = steps[i];
  if (!s) return null;
  const isVs = s.app === "Vishwaship";
  const accent = isVs ? "var(--m-f0712c,#F0712C)" : "#0B6E99";

  return (
    <div className="gv" style={{ borderRadius: 14, overflow: "hidden", background: "var(--m-0b1f3a,#0b1f3a)", color: "#fff", boxShadow: "0 8px 28px rgba(11,31,58,.18)" }}>
      <style>{`
        .gv-stage{position:relative;aspect-ratio:16/9;background:var(--m-eef2f8,#eef2f8);color:var(--m-102a5c,#102a5c);overflow:hidden}
        .gv-win{position:absolute;inset:4% 4% 15% 4%;background:#fff;border-radius:10px;box-shadow:0 6px 24px rgba(16,42,92,.15);display:flex;flex-direction:column;overflow:hidden;animation:gv-in .45s ease}
        .gv-bar{display:flex;align-items:center;gap:6px;padding:7px 10px;background:#f4f6fb;border-bottom:1px solid var(--m-e3e8f2,#e3e8f2);font-size:clamp(9px,1.4vw,12px)}
        .gv-dot{width:9px;height:9px;border-radius:50%}
        .gv-body{flex:1;padding:clamp(10px,2.6vw,26px);display:flex;flex-direction:column;gap:clamp(6px,1.4vw,12px)}
        .gv-crumb{font-size:clamp(9px,1.3vw,12px);color:var(--m-6b7183,#6b7183)}
        .gv-title{font-size:clamp(13px,2.4vw,22px);font-weight:700;line-height:1.25;animation:gv-up .5s ease}
        .gv-detail{font-size:clamp(10px,1.5vw,13px);color:var(--m-4a5470,#4a5470)}
        .gv-fields{display:flex;flex-wrap:wrap;gap:6px}
        .gv-field{font-family:ui-monospace,Consolas,monospace;font-size:clamp(9px,1.3vw,12px);background:#f1f4fa;border:1px dashed #b9c4da;border-radius:6px;padding:3px 8px}
        .gv-btn{align-self:flex-start;margin-top:auto;position:relative;border-radius:8px;color:#fff;font-weight:700;padding:clamp(6px,1.2vw,10px) clamp(12px,2vw,18px);font-size:clamp(10px,1.6vw,14px);animation:gv-pulse 1.6s ease-in-out infinite}
        .gv-cursor{position:absolute;right:-18px;bottom:-16px;font-size:clamp(16px,2.6vw,24px);animation:gv-click 1.6s ease-in-out infinite;filter:drop-shadow(0 2px 2px rgba(0,0,0,.3))}
        .gv-cap{position:absolute;left:4%;right:4%;bottom:3%;text-align:center;font-size:clamp(11px,1.9vw,16px);font-weight:600;background:rgba(11,31,58,.86);color:#fff;border-radius:8px;padding:6px 10px;line-height:1.35}
        .gv-num{position:absolute;top:5.5%;right:6%;font-size:clamp(9px,1.3vw,12px);font-weight:700;color:#fff;border-radius:999px;padding:2px 9px}
        .gv-ctl{display:flex;align-items:center;gap:8px;padding:8px 10px}
        .gv-ctl button{background:transparent;border:0;color:#fff;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:8px}
        .gv-ctl button:hover{background:rgba(255,255,255,.12)}
        .gv-seg{flex:1;display:flex;gap:3px}
        .gv-seg span{flex:1;height:5px;border-radius:3px;background:rgba(255,255,255,.22);overflow:hidden;cursor:pointer}
        .gv-seg span i{display:block;height:100%;background:var(--m-f0712c,#F0712C)}
        @keyframes gv-in{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
        @keyframes gv-up{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
        @keyframes gv-pulse{0%,100%{box-shadow:0 0 0 0 rgba(240,113,44,.55)}50%{box-shadow:0 0 0 10px rgba(240,113,44,0)}}
        @keyframes gv-click{0%,100%{transform:translate(8px,8px)}45%{transform:translate(0,0)}55%{transform:translate(0,0) scale(.85)}}
        @media (prefers-reduced-motion:reduce){.gv-win,.gv-title,.gv-btn,.gv-cursor{animation:none}}
      `}</style>
      <div className="gv-stage" aria-live="polite">
        <div className="gv-win" key={`${guide.key}-${method}-${i}`}>
          <div className="gv-bar">
            <span className="gv-dot" style={{ background: "#ff5f57" }} /><span className="gv-dot" style={{ background: "#febc2e" }} /><span className="gv-dot" style={{ background: "#28c840" }} />
            <b style={{ marginLeft: 6 }}>{s.app}</b>
          </div>
          <div className="gv-body">
            {s.path?.length ? <div className="gv-crumb">{s.path.join("  ›  ")}</div> : null}
            <div className="gv-title">{s.title}</div>
            {s.detail && <div className="gv-detail">{s.detail}</div>}
            {s.fields?.length ? <div className="gv-fields">{s.fields.map((f) => <span key={f} className="gv-field">{f}</span>)}</div> : null}
            {s.click && <span className="gv-btn" style={{ background: accent }}>{s.click}<span className="gv-cursor" aria-hidden>👆</span></span>}
          </div>
        </div>
        <span className="gv-num" style={{ background: accent }}>Step {i + 1} / {steps.length}</span>
        <div className="gv-cap">{s.hi}</div>
        {!playing && i === 0 && elapsed === 0 && (
          <button type="button" onClick={() => setPlaying(true)} aria-label={`Play the ${guide.name} video guide`}
            style={{ position: "absolute", inset: 0, margin: "auto", width: 74, height: 74, borderRadius: "50%", border: 0, background: "rgba(240,113,44,.95)", color: "#fff", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 6px 20px rgba(0,0,0,.25)" }}>
            <Play size={34} aria-hidden style={{ marginLeft: 4 }} />
          </button>
        )}
      </div>
      <div className="gv-ctl">
        <button type="button" aria-label="Previous step" onClick={() => go(i - 1)}><ChevronLeft size={18} /></button>
        <button type="button" aria-label={playing ? "Pause" : done ? "Replay" : "Play"} onClick={() => { if (done) { go(0); setPlaying(true); } else setPlaying(!playing); }}>
          {playing ? <Pause size={18} /> : done ? <RotateCcw size={18} /> : <Play size={18} />}
        </button>
        <button type="button" aria-label="Next step" onClick={() => go(i + 1)}><ChevronRight size={18} /></button>
        <div className="gv-seg" role="group" aria-label="Steps">
          {steps.map((_, n) => (
            <span key={n} role="button" tabIndex={0} aria-label={`Go to step ${n + 1}`} onClick={() => go(n)} onKeyDown={(e) => { if (e.key === "Enter") go(n); }}>
              <i style={{ width: n < i ? "100%" : n === i ? `${Math.min(100, (elapsed / STEP_MS) * 100)}%` : "0%" }} />
            </span>
          ))}
        </div>
        <button type="button" aria-label={voice ? "Turn voice off" : "Turn Hindi voice on"} title={voice ? "Voice on" : "Hindi voice"} onClick={() => { const v = !voice; setVoice(v); if (!v) try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } }}>
          {voice ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>
      </div>
    </div>
  );
}
