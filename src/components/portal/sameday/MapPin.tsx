"use client";
import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { type LatLng, isShortMapLink, parseLocation } from "@/lib/same-day";

const TILE = 256;
const toPx = (p: LatLng, z: number) => {
  const n = TILE * 2 ** z, s = Math.sin((p.lat * Math.PI) / 180);
  return { x: ((p.lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};
const toLatLng = (x: number, y: number, z: number): LatLng => {
  const n = TILE * 2 ** z;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI, lng = (x / n) * 360 - 180;
  return { lat: Math.floor(lat * 1e6) / 1e6, lng: Math.floor(lng * 1e6) / 1e6 };
};

/** Small map (OpenStreetMap): drag to move, tap to put the pin. Or paste a Google Maps link / coordinates. */
export function MapPin({ label, start, value, onChange }: { label: string; start: LatLng; value: LatLng | null; onChange: (p: LatLng) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [z, setZ] = useState(value ? 16 : 12);
  const [c, setC] = useState<LatLng>(value ?? start);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; px: { x: number; y: number }; moved: boolean } | null>(null);
  const H = 260;

  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el); setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // another city or another saved address: the map goes there
  const key = `${start.lat},${start.lng}`, vKey = value ? `${value.lat},${value.lng}` : "";
  useEffect(() => { if (!value) { setC(start); setZ(12); } }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!value) return;
    const a = toPx(value, z), b = toPx(c, z);
    if (Math.abs(a.x - b.x) > w / 2 || Math.abs(a.y - b.y) > H / 2) { setC(value); setZ((x) => Math.max(x, 16)); }
  }, [vKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const mid = toPx(c, z), left = mid.x - w / 2, top = mid.y - H / 2, max = 2 ** z;
  const tiles: Array<{ x: number; y: number }> = [];
  if (w) for (let x = Math.floor(left / TILE); x * TILE < left + w; x++) for (let y = Math.floor(top / TILE); y * TILE < top + H; y++) if (x >= 0 && y >= 0 && x < max && y < max) tiles.push({ x, y });
  const pin = value ? toPx(value, z) : null;

  function up(e: React.PointerEvent) {
    const d = drag.current; drag.current = null;
    if (!d || d.moved) return;
    const r = box.current!.getBoundingClientRect();
    setErr(null); onChange(toLatLng(left + e.clientX - r.left, top + e.clientY - r.top, z));
  }
  function keys(e: React.KeyboardEvent) {
    const step = { ArrowUp: [0, -40], ArrowDown: [0, 40], ArrowLeft: [-40, 0], ArrowRight: [40, 0] }[e.key];
    if (step) { e.preventDefault(); setC(toLatLng(mid.x + step[0], mid.y + step[1], z)); }
    if (e.key === "Enter") { e.preventDefault(); onChange(c); }
  }
  async function read() {
    const t = text.trim(); if (!t) return;
    setErr(null);
    let p = parseLocation(t);
    if (!p && isShortMapLink(t)) {
      setBusy(true);
      try {
        const r = await fetch("/api/portal/same-day/locate/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: t }) });
        const j = await r.json().catch(() => ({}));
        if (r.ok) p = j; else setErr(j.error?.message ?? null);
      } catch { setErr("No internet connection. Please try again."); } finally { setBusy(false); }
      if (!p) return;
    }
    if (!p) { setErr("We could not read a place from this. Paste a Google Maps link, or put the pin on the map."); return; }
    onChange(p); setC(p); setZ(16); setText("");
  }

  return (
    <div className="col" style={{ gap: 8 }}>
      <span className="small b">{label}</span>
      <div className="row" style={{ gap: 8 }}>
        <input className="input" style={{ flex: 1, minWidth: 0 }} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void read(); } }} placeholder="Paste a Google Maps link" aria-label={`${label}: Google Maps link or coordinates`} />
        <button type="button" className="btn btn-sm btn-outline" onClick={read} disabled={busy || !text.trim()}>{busy ? "Reading…" : "Find"}</button>
      </div>
      <div ref={box} role="application" aria-label={`${label}. Arrow keys move the map, Enter puts the pin in the middle.`} tabIndex={0} onKeyDown={keys}
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, px: mid, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { const d = drag.current; if (!d) return; const dx = e.clientX - d.x, dy = e.clientY - d.y; if (!d.moved && Math.hypot(dx, dy) < 6) return; d.moved = true; setC(toLatLng(d.px.x - dx, d.px.y - dy, z)); }}
        onPointerUp={up} onPointerCancel={() => { drag.current = null; }}
        style={{ position: "relative", height: H, overflow: "hidden", borderRadius: 10, border: "1px solid var(--line)", background: "#e8ecf3", touchAction: "none", cursor: "crosshair", userSelect: "none" }}>
        {tiles.map((t) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={`${z}/${t.x}/${t.y}`} src={`https://tile.openstreetmap.org/${z}/${t.x}/${t.y}.png`} alt="" draggable={false} width={TILE} height={TILE} style={{ position: "absolute", left: Math.round(t.x * TILE - left), top: Math.round(t.y * TILE - top), maxWidth: "none", pointerEvents: "none" }} />
        ))}
        {pin && <svg width="30" height="40" viewBox="0 0 30 40" aria-hidden style={{ position: "absolute", left: pin.x - left - 15, top: pin.y - top - 39, pointerEvents: "none" }}><path d="M15 39C15 39 28 24 28 14A13 13 0 1 0 2 14C2 24 15 39 15 39Z" fill="#f0712c" stroke="#fff" strokeWidth="2" /><circle cx="15" cy="14" r="5" fill="#fff" /></svg>}
        <span style={{ position: "absolute", right: 8, top: 8, display: "grid", gap: 6 }} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
          <button type="button" className="btn btn-sm btn-outline" style={{ background: "#fff", width: 40, height: 40, padding: 0 }} aria-label="Zoom in" onClick={() => setZ((x) => Math.min(18, x + 1))}><Plus size={16} /></button>
          <button type="button" className="btn btn-sm btn-outline" style={{ background: "#fff", width: 40, height: 40, padding: 0 }} aria-label="Zoom out" onClick={() => setZ((x) => Math.max(5, x - 1))}><Minus size={16} /></button>
        </span>
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} style={{ position: "absolute", right: 0, bottom: 0, fontSize: 10, background: "rgba(255,255,255,.85)", color: "#333", padding: "1px 5px" }}>© OpenStreetMap</a>
      </div>
      <span className="small" aria-live="polite">{value ? <span className="t-credit b">Pin is set. Tap the map to change it.</span> : <span className="muted">Tap the exact place on the map. Drag to move, + to zoom in.</span>}</span>
      {err && <span className="err small" role="alert">{err}</span>}
    </div>
  );
}
