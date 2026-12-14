"use client";
import { ArrowLeft, ArrowRight, GripVertical, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { ImageUpload, mediaSrc } from "./ui";

/**
 * Product photos: add, remove, replace, reorder (drag on desktop, arrows on phones), choose the main photo, alt text.
 * The first photo is the main photo everywhere (cards, cart, catalogue). Files are checked on the server (type, size).
 */
export function PhotoManager({ images, alts, max, onChange, onAlts }: {
  images: string[]; alts: Record<string, string>; max: number;
  onChange: (next: string[]) => void; onAlts: (next: Record<string, string>) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [replacing, setReplacing] = useState<number | null>(null);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= images.length || from === to) return;
    const next = [...images]; const [x] = next.splice(from, 1); next.splice(to, 0, x); onChange(next);
  };
  return (
    <div>
      <ul className="os-photos" aria-label="Product photos">
        {images.map((m, i) => (
          <li key={m} className={`${over === i && drag !== null && drag !== i ? "over" : ""}${i === 0 ? " main" : ""}`}
            draggable onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDrag(null); setOver(null); }}
            onDragOver={(e) => { e.preventDefault(); setOver(i); }} onDrop={(e) => { e.preventDefault(); if (drag !== null) move(drag, i); setDrag(null); setOver(null); }}>
            <div className="ph">
              <img src={mediaSrc(m)} alt={alts[m] || `Photo ${i + 1}`} />
              {i === 0 && <span className="badge">Main</span>}
              <span className="grip" aria-hidden><GripVertical size={14} /></span>
            </div>
            <div className="acts">
              <button type="button" className="os-ic" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move photo ${i + 1} left`}><ArrowLeft size={14} /></button>
              <button type="button" className="os-ic" onClick={() => move(i, i + 1)} disabled={i === images.length - 1} aria-label={`Move photo ${i + 1} right`}><ArrowRight size={14} /></button>
              {i > 0 && <button type="button" className="os-ic" onClick={() => move(i, 0)} aria-label={`Make photo ${i + 1} the main photo`} title="Make main photo"><Star size={14} /></button>}
              <button type="button" className="os-ic" onClick={() => { onChange(images.filter((x) => x !== m)); const { [m]: _gone, ...rest } = alts; void _gone; onAlts(rest); }} aria-label={`Remove photo ${i + 1}`}><Trash2 size={14} /></button>
            </div>
            <input className="input alt" maxLength={200} placeholder="Describe the photo (alt text)" aria-label={`Alt text for photo ${i + 1}`} value={alts[m] ?? ""} onChange={(e) => onAlts({ ...alts, [m]: e.target.value })} />
            {replacing === i
              ? <ImageUpload label="Choose new photo" onDone={(mid) => { const next = [...images]; next[i] = mid; onChange(next); const { [m]: old, ...rest } = alts; onAlts(old ? { ...rest, [mid]: old } : rest); setReplacing(null); }} />
              : <button type="button" className="link small" onClick={() => setReplacing(i)}>Replace</button>}
          </li>
        ))}
      </ul>
      <div style={{ marginTop: 10 }}>{images.length < max && <ImageUpload label="Add photo" onDone={(mid) => onChange([...images, mid])} />}</div>
      <p className="small muted" style={{ marginTop: 6 }}>Up to {max} photos (JPG, PNG or WebP, under 1.5 MB each). Drag to reorder; the first is the main photo. Photos are shown whole on the store, never cropped.</p>
    </div>
  );
}
