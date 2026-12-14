"use client";
import { ChevronDown, ChevronUp, Copy, Monitor, Smartphone, Tablet, Trash2 } from "lucide-react";
import { useState } from "react";
import { ANN_ICONS, ANN_MODES, ANN_PAGES, type Announcement, type AnnouncementBar as Bar, DEFAULT_BAR, scheduleState } from "@/lib/store-announcement";
import { GALLERY_LAYOUTS, type GallerySettings, readGallery } from "@/lib/store-themes";
import { AnnouncementBar } from "@/components/store/AnnouncementBar";

const newId = () => `a${Math.random().toString(36).slice(2, 9)}`;
const STATE_LABEL = { live: "Live now", scheduled: "Scheduled", ended: "Ended", off: "Off" } as const;
const WIDTH = { desktop: "100%", tablet: 768, mobile: 375 } as const;

/**
 * Theme Editor → Announcement bar. Several announcements with schedule, priority, page and device rules, styling,
 * animation and a live desktop / tablet / mobile preview. It is part of the theme draft: buyers see it after Publish.
 */
export function AnnouncementEditor({ value, onChange, legacyText, max, slug }: { value: Bar | undefined; onChange: (v: Bar) => void; legacyText?: string; max: number; slug: string }) {
  const bar: Bar = value ?? { ...DEFAULT_BAR, items: legacyText ? [{ id: newId(), text: legacyText, icon: "", enabled: true, ctaText: "", ctaHref: "", code: "", startsAt: "", endsAt: "", priority: 0, pages: ["all"], devices: "all" }] : [] };
  const [open, setOpen] = useState<string | null>(null);
  const [dev, setDev] = useState<keyof typeof WIDTH>("desktop");
  const set = (patch: Partial<Bar>) => onChange({ ...bar, ...patch });
  const st = (patch: Partial<Bar["style"]>) => set({ style: { ...bar.style, ...patch } });
  const item = (id: string, patch: Partial<Announcement>) => set({ items: bar.items.map((a) => (a.id === id ? { ...a, ...patch } : a)) });
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= bar.items.length) return; const n = [...bar.items]; [n[i], n[j]] = [n[j], n[i]]; set({ items: n }); };
  const add = () => { const a: Announcement = { id: newId(), text: "Free shipping on prepaid orders", icon: "🚚", enabled: true, ctaText: "", ctaHref: "", code: "", startsAt: "", endsAt: "", priority: 0, pages: ["all"], devices: "all" }; set({ items: [...bar.items, a], enabled: true }); setOpen(a.id); };
  // preview: what buyers would see now (enabled + in schedule), regardless of page rules
  const previewItems = bar.items.filter((a) => scheduleState(a, bar.timezone) === "live").sort((x, y) => y.priority - x.priority).slice(0, max)
    .map((a) => ({ id: a.id, text: a.text, icon: a.icon, ctaText: a.ctaText, ctaHref: a.ctaHref ? "#" : "", code: a.code, devices: a.devices }));

  return (
    <div>
      <label className="row" style={{ gap: 8, alignItems: "center" }}><input type="checkbox" checked={bar.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> <b className="small">Show the announcement bar</b></label>
      {!value && legacyText && <p className="tiny muted">Your current one-line announcement is copied here. Once you save, this bar replaces it.</p>}

      <div className="os-ann-list" style={{ marginTop: 10 }}>
        {bar.items.map((a, i) => {
          const s = scheduleState(a, bar.timezone);
          return (
            <div key={a.id} className={`os-ann-row${a.enabled ? "" : " off"}`}>
              <div className="row" style={{ gap: 6, alignItems: "center" }}>
                <button type="button" className="os-ic" style={{ flex: 1, textAlign: "left", color: "inherit" }} onClick={() => setOpen(open === a.id ? null : a.id)} aria-expanded={open === a.id}>
                  <span className="small">{a.icon} {a.text || <i className="muted">Empty</i>}</span>
                </button>
                <span className={`os-ann-state ${s}`}>{STATE_LABEL[s]}</span>
                <button type="button" className="os-ic" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up"><ChevronUp size={14} /></button>
                <button type="button" className="os-ic" onClick={() => move(i, 1)} disabled={i === bar.items.length - 1} aria-label="Move down"><ChevronDown size={14} /></button>
                <button type="button" className="os-ic" aria-label="Duplicate" disabled={bar.items.length >= max} onClick={() => set({ items: [...bar.items.slice(0, i + 1), { ...a, id: newId() }, ...bar.items.slice(i + 1)] })}><Copy size={14} /></button>
                <button type="button" className="os-ic" aria-label="Delete" onClick={() => { if (confirm("Delete this announcement?")) set({ items: bar.items.filter((x) => x.id !== a.id) }); }}><Trash2 size={14} /></button>
              </div>
              {open === a.id && (
                <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                  <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={a.enabled} onChange={(e) => item(a.id, { enabled: e.target.checked })} /> On</label>
                  <div className="row" style={{ gap: 6 }}>
                    <select className="input select" style={{ width: 70 }} value={a.icon} onChange={(e) => item(a.id, { icon: e.target.value })} aria-label="Icon">{ANN_ICONS.map((x) => <option key={x} value={x}>{x || "—"}</option>)}</select>
                    <input className="input" style={{ flex: 1, minWidth: 0 }} maxLength={160} value={a.text} onChange={(e) => item(a.id, { text: e.target.value })} aria-label="Announcement text" placeholder="Free shipping above ₹499" />
                  </div>
                  <div className="grid2">
                    <div className="field"><label>Button text</label><input className="input" maxLength={30} value={a.ctaText} onChange={(e) => item(a.id, { ctaText: e.target.value })} placeholder="Shop now" /></div>
                    <div className="field"><label>Button link</label><input className="input" maxLength={300} value={a.ctaHref} onChange={(e) => item(a.id, { ctaHref: e.target.value.trim() })} placeholder="/shop/ or https://…" /></div>
                    <div className="field"><label>Coupon code (buyers can copy)</label><input className="input" maxLength={30} value={a.code} onChange={(e) => item(a.id, { code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "") })} placeholder="DIWALI10" /></div>
                    <div className="field"><label>Priority (higher shows first)</label><input className="input" type="number" min={0} max={100} value={a.priority} onChange={(e) => item(a.id, { priority: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })} /></div>
                    <div className="field"><label>Start (India time)</label><input className="input" type="datetime-local" value={a.startsAt} onChange={(e) => item(a.id, { startsAt: e.target.value.slice(0, 16) })} /></div>
                    <div className="field"><label>End (India time)</label><input className="input" type="datetime-local" value={a.endsAt} onChange={(e) => item(a.id, { endsAt: e.target.value.slice(0, 16) })} /></div>
                    <div className="field"><label>Devices</label><select className="input select" value={a.devices} onChange={(e) => item(a.id, { devices: e.target.value as Announcement["devices"] })}><option value="all">Phones and computers</option><option value="desktop">Computers only</option><option value="mobile">Phones only</option></select></div>
                  </div>
                  {a.startsAt && a.endsAt && a.endsAt <= a.startsAt && <p className="small red" style={{ margin: 0 }}>The end is before the start.</p>}
                  <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="small">Show on</legend>
                    <div className="row wrap" style={{ gap: 10 }}>{(Object.keys(ANN_PAGES) as Array<keyof typeof ANN_PAGES>).map((k) => (
                      <label key={k} className="row small" style={{ gap: 4 }}><input type="checkbox" checked={a.pages.includes(k)} onChange={(e) => {
                        let p = e.target.checked ? [...a.pages.filter((x) => (k === "all" ? false : x !== "all")), k] : a.pages.filter((x) => x !== k);
                        if (!p.length) p = ["all"];
                        item(a.id, { pages: p });
                      }} />{ANN_PAGES[k]}</label>))}</div>
                    <p className="tiny muted" style={{ margin: "4px 0 0" }}>Never shown on the checkout page, so buyers are not distracted while paying.</p>
                  </fieldset>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {bar.items.length < max ? <button type="button" className="btn btn-outline btn-sm" style={{ marginTop: 8 }} onClick={add}>+ Add announcement</button> : <p className="tiny muted">Up to {max} announcements.</p>}

      <details style={{ marginTop: 12 }}>
        <summary className="small" style={{ fontWeight: 600, cursor: "pointer" }}>Look & animation</summary>
        <div className="grid2" style={{ marginTop: 8 }}>
          <div className="field"><label>Animation</label><select className="input select" value={bar.mode} onChange={(e) => set({ mode: e.target.value as Bar["mode"] })}>{Object.entries(ANN_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          {(bar.mode === "rotate" || bar.mode === "slide") && <div className="field"><label>Seconds each</label><input className="input" type="number" min={2} max={30} value={bar.interval} onChange={(e) => set({ interval: Math.max(2, Math.min(30, Number(e.target.value) || 5)) })} /></div>}
          {bar.mode === "marquee" && <div className="field"><label>Scroll speed</label><input type="range" min={20} max={200} value={bar.speed} onChange={(e) => set({ speed: Number(e.target.value) })} /></div>}
          {bar.mode !== "static" && <div className="field"><label>Transition (ms)</label><input className="input" type="number" min={100} max={2000} step={50} value={bar.transitionMs} onChange={(e) => set({ transitionMs: Math.max(100, Math.min(2000, Number(e.target.value) || 500)) })} /></div>}
          <div className="field"><label>Background</label><input type="color" value={bar.style.bg} onChange={(e) => st({ bg: e.target.value })} /></div>
          <div className="field"><label>Text colour</label><input type="color" value={bar.style.color} onChange={(e) => st({ color: e.target.value })} /></div>
          <div className="field"><label>Button colour</label><input type="color" value={bar.style.ctaBg} onChange={(e) => st({ ctaBg: e.target.value })} /></div>
          <div className="field"><label>Button text colour</label><input type="color" value={bar.style.ctaColor} onChange={(e) => st({ ctaColor: e.target.value })} /></div>
          <div className="field"><label>Font</label><select className="input select" value={bar.style.font} onChange={(e) => st({ font: e.target.value as Bar["style"]["font"] })}><option value="theme">Store body font</option><option value="heading">Store heading font</option><option value="system">Phone default</option></select></div>
          <div className="field"><label>Text size</label><input className="input" type="number" min={11} max={20} value={bar.style.size} onChange={(e) => st({ size: Math.max(11, Math.min(20, Number(e.target.value) || 13)) })} /></div>
          <div className="field"><label>Boldness</label><select className="input select" value={bar.style.weight} onChange={(e) => st({ weight: e.target.value as Bar["style"]["weight"] })}><option value="400">Normal</option><option value="500">Medium</option><option value="600">Semi-bold</option><option value="700">Bold</option></select></div>
          <div className="field"><label>Align</label><select className="input select" value={bar.style.align} onChange={(e) => st({ align: e.target.value as Bar["style"]["align"] })}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></div>
          <div className="field"><label>Height (px)</label><input className="input" type="number" min={28} max={64} value={bar.style.height} onChange={(e) => st({ height: Math.max(28, Math.min(64, Number(e.target.value) || 38)) })} /></div>
          <div className="field"><label>Side padding (px)</label><input className="input" type="number" min={0} max={40} value={bar.style.padX} onChange={(e) => st({ padX: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })} /></div>
          <div className="field"><label>Border</label><select className="input select" value={bar.style.border} onChange={(e) => st({ border: e.target.value as Bar["style"]["border"] })}><option value="none">None</option><option value="bottom">Bottom</option><option value="top">Top</option><option value="both">Top and bottom</option></select></div>
          {bar.style.border !== "none" && <div className="field"><label>Border colour</label><input type="color" value={bar.style.borderColor} onChange={(e) => st({ borderColor: e.target.value })} /></div>}
        </div>
        <div className="row wrap" style={{ gap: 14, marginTop: 6 }}>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={bar.sticky} onChange={(e) => set({ sticky: e.target.checked })} /> Stay on top while scrolling</label>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={bar.closable} onChange={(e) => set({ closable: e.target.checked })} /> Buyers can close it</label>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={bar.pauseOnHover} onChange={(e) => set({ pauseOnHover: e.target.checked })} /> Pause on mouse over</label>
        </div>
        <p className="tiny muted">Buyers whose phone is set to reduce motion see the announcements without animation.</p>
      </details>

      <div style={{ marginTop: 12 }}>
        <div className="row" style={{ gap: 6, alignItems: "center", marginBottom: 6 }}>
          <b className="small" style={{ flex: 1 }}>Live preview</b>
          {(["desktop", "tablet", "mobile"] as const).map((d) => <button key={d} type="button" className={`os-ic${dev === d ? " on" : ""}`} aria-pressed={dev === d} aria-label={`${d} preview`} onClick={() => setDev(d)}>{d === "desktop" ? <Monitor size={15} /> : d === "tablet" ? <Tablet size={15} /> : <Smartphone size={15} />}</button>)}
        </div>
        <div className="os-devprev" style={{ width: WIDTH[dev], maxWidth: "100%" }}>
          <div className="sf-root" style={{ ["--sf-bfont" as string]: "inherit", ["--sf-hfont" as string]: "inherit" }}>
            {bar.enabled && previewItems.length
              ? <AnnouncementBar key={`${dev}-${bar.mode}-${previewItems.length}`} store={`preview-${slug}`} items={previewItems} look={{ ...bar, sticky: false }} />
              : <p className="tiny muted" style={{ padding: 10, margin: 0 }}>{bar.enabled ? "No announcement is live right now (check On / schedule)." : "The bar is off."}</p>}
          </div>
          <div className="fakehead">Your store</div>
        </div>
        <p className="tiny muted" style={{ marginTop: 6 }}>Save draft, then Publish to show it to buyers.</p>
      </div>
    </div>
  );
}

/** Theme Editor → Product gallery: layout, how photos fit, shape and hover zoom. */
export function GalleryEditor({ value, onChange }: { value: GallerySettings | undefined; onChange: (v: GallerySettings) => void }) {
  const g = readGallery(value);
  const set = (p: Partial<GallerySettings>) => onChange({ ...g, ...p });
  return (
    <div className="grid2">
      <div className="field"><label>Layout</label><select className="input select" value={g.layout} onChange={(e) => set({ layout: e.target.value as GallerySettings["layout"] })}>{Object.entries(GALLERY_LAYOUTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      <div className="field"><label>Photo fit</label><select className="input select" value={g.fit} onChange={(e) => set({ fit: e.target.value as GallerySettings["fit"] })}><option value="contain">Whole photo (recommended)</option><option value="cover">Fill the box (may cut edges)</option></select></div>
      <div className="field"><label>Shape</label><select className="input select" value={g.ratio} onChange={(e) => set({ ratio: e.target.value as GallerySettings["ratio"] })}><option value="square">Square</option><option value="portrait">Tall (4:5)</option><option value="landscape">Wide (4:3)</option></select></div>
      <label className="row small" style={{ gap: 6, alignItems: "center" }}><input type="checkbox" checked={g.hoverZoom} onChange={(e) => set({ hoverZoom: e.target.checked })} /> Zoom when the mouse is over the photo</label>
      <p className="tiny muted" style={{ gridColumn: "1/-1", margin: 0 }}>On phones buyers swipe through photos; tapping opens full screen with pinch zoom. Every layout works on phones.</p>
    </div>
  );
}
