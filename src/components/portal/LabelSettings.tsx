"use client";
import { useEffect, useState } from "react";
import { BIG_LOGO, BRAND_FONTS, BRAND_LINE, BRAND_SCALE_MAX, BRAND_SCALE_MIN, type BrandFont, LABEL_PRINT_FIELDS, type LabelPrintFields, brandScale, layoutBrandText, tooLight } from "@/lib/label-brand";
import { LABEL_FORMATS } from "@/lib/org-settings";
import { PRINT_HINT } from "@/lib/order-view";

type V = { format: string; showSellerAddress: boolean; showProducts: boolean; showCodAmount: boolean; showOrderValue: boolean; showSellerPhone: boolean; showLogo: boolean; logo: string; brandMode: "logo" | "text"; brandText: string; logoSize: "s" | "m" | "l"; brandFont: BrandFont; brandBold: boolean; brandItalic: boolean; brandUnderline: boolean; brandCaps: boolean; brandColor: string; brandScale?: number; printFields: LabelPrintFields; bigLogo: boolean };
const COLORS = [["#000000", "Black"], ["#0b1f3a", "Navy"], ["#1d4ed8", "Blue"], ["#047857", "Green"], ["#b91c1c", "Red"], ["#c2410c", "Orange"], ["#7e22ce", "Purple"], ["#be185d", "Pink"]] as const;
const PLAIN = { brandFont: "modern", brandBold: true, brandItalic: false, brandUnderline: false, brandCaps: true, brandColor: "#000000", brandScale: 100 } as const;
/** The label's logo cell in points (48 x 11 mm, 1.4 mm padding), so the preview has the printed proportions. */
const CELL = { w: 136, h: 31.2, pad: 4 };
const BIG_CELL = { w: 272 * BIG_LOGO.share, h: 31.2 + (BIG_LOGO.extraMm * 72) / 25.4, pad: 4 };

const cellOf = (v: V) => (v.bigLogo ? BIG_CELL : CELL);

/** The brand name drawn as the label PDF draws it (same layout code), measured with the screen's own font. */
function BrandText({ v, text }: { v: V; text: string }) {
  const CELL = cellOf(v);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []); // text is measured in the browser only
  if (!ready) return null;
  const css = BRAND_FONTS.find((f) => f.key === v.brandFont)!.css;
  const weight = v.brandBold ? 700 : 400, style = v.brandItalic ? "italic" : "normal";
  const g = document.createElement("canvas").getContext("2d")!;
  g.font = `${style} ${weight} 100px ${css}`;
  const { lines, size } = layoutBrandText(v.brandCaps ? text.toUpperCase() : text, CELL.w - 2 * CELL.pad, CELL.h - 2 * CELL.pad, brandScale(v), (s) => g.measureText(s).width / 10);
  const lh = size * BRAND_LINE, top = (CELL.h - lh * lines.length) / 2;
  return (
    <svg viewBox={`0 0 ${CELL.w} ${CELL.h}`} width="100%" height="100%" role="img" aria-label={text} style={{ display: "block" }}>
      {lines.map((l, i) => {
        const y = top + lh * (i + 1) - size * 0.2, w = (g.measureText(l).width / 100) * size;
        return (
          <g key={i} fill={v.brandColor}>
            <text x={CELL.w / 2} y={y} textAnchor="middle" style={{ fontFamily: css, fontSize: `${size}px`, fontWeight: weight, fontStyle: style, letterSpacing: 0 }}>{l}</text>
            {v.brandUnderline && <rect x={(CELL.w - w) / 2} y={y + size * 0.08} width={w} height={size * 0.06} />}
          </g>
        );
      })}
    </svg>
  );
}

/** Max size of the stored logo (the PNG data URL), matching the server's limit. */
const MAX_LOGO_CHARS = 400_000;

/**
 * Reads any picture (PNG, JPG, WebP) and turns it into a PNG the label PDF can use, scaled down so it stays small.
 * Transparent areas stay transparent; the picture is never stretched.
 */
async function toLabelPng(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("This file could not be read as a picture")); i.src = url; });
    for (const max of [900, 640, 420, 300]) {
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      const out = c.toDataURL("image/png");
      if (out.length <= MAX_LOGO_CHARS) return out;
    }
    throw new Error("This logo is too detailed — please upload a simpler or smaller image");
  } finally { URL.revokeObjectURL(url); }
}

/** Default label format, and the customer's own logo on the Vishwaship label (Vishwaship's logo stays, small, at the side). */
export function LabelSettings({ initial, invoiceLogo, businessName = "", whiteLabel = null }: { initial: V; invoiceLogo?: string; businessName?: string; /** white-label account: the brand name printed in place of Vishwaship */ whiteLabel?: string | null; carrierFormats?: Record<string, string[]> }) {
  const [v, setV] = useState<V>({ ...initial, brandText: initial.brandText || businessName });
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [err, setErr] = useState("");
  const [logoErr, setLogoErr] = useState("");
  const [preview, setPreview] = useState<{ busy: boolean; error: string }>({ busy: false, error: "" });
  const f = LABEL_FORMATS.find((x) => x.key === v.format) ?? LABEL_FORMATS[0];
  const set = <K extends keyof V>(k: K, x: V[K]) => { setV((o) => ({ ...o, [k]: x })); setState("idle"); };
  // the invoice logo can be reused when it is PNG / JPG (the label PDF cannot take WebP)
  const reusable = !!invoiceLogo && /^data:image\/(png|jpeg);base64,/.test(invoiceLogo) && invoiceLogo !== v.logo;
  // what prints in the label's logo cell: the logo, the brand name, or (nothing set / switched off) Vishwaship's logo as before
  const shownLogo = v.showLogo && v.brandMode === "logo" ? v.logo : "";
  const shownText = v.showLogo && v.brandMode === "text" ? v.brandText.trim() : "";
  const active = !!(shownLogo || shownText);
  const box = active ? cellOf(v) : CELL;
  const scale = brandScale(v), pct = Math.round(scale * 100);
  const setPct = (n: number) => set("brandScale", Math.min(BRAND_SCALE_MAX, Math.max(BRAND_SCALE_MIN, Math.round(n))));
  const styleButtons = [["brandBold", "Bold", { fontWeight: 700 }], ["brandItalic", "Italic", { fontStyle: "italic" }], ["brandUnderline", "Underline", { textDecoration: "underline" }], ["brandCaps", "CAPITALS", {}]] as const;

  /** Opens the sample label PDF in a new tab (as Download Label does): the tab opens on the click so it is not blocked. */
  async function openPreview(format: "a4_4up" | "thermal_4x6" | "full_a4_4up" | "full_4x6") {
    setPreview({ busy: true, error: "" });
    const win = window.open("about:blank", "_blank");
    try {
      const r = await fetch("/api/portal/labels/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...v, format, logo: shownLogo, brandText: shownText }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message ?? "Preview not available");
      const url = URL.createObjectURL(await r.blob());
      if (win) win.location.href = url; else window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 120_000);
      setPreview({ busy: false, error: "" });
    } catch (e) {
      win?.close();
      setPreview({ busy: false, error: (e as Error).message });
    }
  }

  async function onLogo(file?: File) {
    setLogoErr("");
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { setLogoErr("Logo must be PNG, JPG or WebP"); return; }
    if (file.size > 3_000_000) { setLogoErr("Logo file must be under 3 MB"); return; }
    try { const png = await toLabelPng(file); setV((o) => ({ ...o, logo: png, showLogo: true })); setState("idle"); }
    catch (e) { setLogoErr((e as Error).message); }
  }
  async function save() {
    setState("saving"); setErr("");
    const r = await fetch("/api/portal/settings/label_settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...v, brandScale: pct }) });
    if (r.ok) setState("saved"); else { setState("error"); setErr((await r.json().catch(() => ({}))).error?.message ?? "Could not save"); }
  }
  // the label's first row, as it prints: the customer's mark large on the left, Vishwaship small beside the date
  const topRow = (
        <div className="mt8" style={{ display: "grid", gridTemplateColumns: active && v.bigLogo ? `${BIG_LOGO.share}fr ${1 - BIG_LOGO.share}fr` : "1fr 1fr", border: "1.5px solid #111", background: "#fff", color: "#111", fontFamily: "Arial, sans-serif" }}>
          {/* the picture is drawn inside a fixed box (as on the label): it can never spill out of its cell */}
          <div style={{ borderRight: "1.5px solid #111", aspectRatio: `${box.w} / ${box.h}`, position: "relative", overflow: "hidden", minWidth: 0 }}>
            <div style={{ position: "absolute", inset: shownText ? 0 : 6, display: "flex", alignItems: "center", justifyContent: "center" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {shownLogo ? <img src={shownLogo} alt="Your logo" style={{ display: "block", width: `${scale * 100}%`, height: `${scale * 100}%`, objectFit: "contain" }} />
                : shownText ? <BrandText v={v} text={shownText} />
                : whiteLabel ? <b style={{ fontSize: 18 }}>{whiteLabel}</b>
                /* eslint-disable-next-line @next/next/no-img-element */
                : <img src="/brand/vishwaship-logo-transparent.png" alt="Vishwaship" style={{ display: "block", width: "90%", height: "70%", objectFit: "contain" }} />}
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateRows: "1fr 1fr" }}>
            <div style={{ borderBottom: "1.5px solid #111", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 6px", fontSize: 11 }}>
              <span>Date: {new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {active && !whiteLabel && <img src="/brand/vishwaship-logo-transparent.png" alt="Vishwaship" style={{ height: 16, width: "auto", maxWidth: "45%", objectFit: "contain" }} />}
            </div>
            <div style={{ display: "flex", alignItems: "center", padding: "0 6px", fontSize: 11, fontWeight: 700 }}>AWB: 1234567890123</div>
          </div>
        </div>
  );
  return (
    <div className="split" style={{ gap: 16, alignItems: "start" }}>
      <div style={{ display: "grid", gap: 16 }}>
        <section className="card" style={{ padding: 18 }} aria-labelledby="lbl-brand">
          <b id="lbl-brand" className="small">Your brand on the label</b>
          <p className="tiny muted" style={{ margin: "4px 0 10px" }}>Your logo or brand name prints at the top of every label, so your buyer sees your brand first.{whiteLabel ? "" : " The Vishwaship logo stays small at the side."}</p>
          <div className="row wrap" style={{ gap: 16 }} role="radiogroup" aria-label="Show on the label">
            <label className="check small"><input type="radio" name="brand-mode" checked={v.brandMode === "logo"} onChange={() => setV((o) => ({ ...o, brandMode: "logo", showLogo: !!o.logo }))} /> My logo (picture)</label>
            <label className="check small"><input type="radio" name="brand-mode" checked={v.brandMode === "text"} onChange={() => setV((o) => ({ ...o, brandMode: "text", showLogo: !!o.brandText.trim() }))} /> My brand name (text)</label>
          </div>

          {v.brandMode === "logo" ? (
            <div className="row wrap mt12" style={{ gap: 12, alignItems: "center" }}>
              <div style={{ width: 160, height: 64, boxSizing: "border-box", padding: 4, border: "1px dashed var(--line)", borderRadius: 8, background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", flexShrink: 0 }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {v.logo ? <img src={v.logo} alt="Your logo" style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }} /> : <span className="tiny muted">No logo yet</span>}
              </div>
              <div style={{ display: "grid", gap: 6 }}>
                <label className="btn btn-sm btn-outline" style={{ cursor: "pointer" }}>
                  {v.logo ? "Change logo" : "Upload logo"}
                  <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { onLogo(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
                {reusable && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setV((o) => ({ ...o, logo: invoiceLogo!, showLogo: true }))}>Use my invoice logo</button>}
                {v.logo && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setV((o) => ({ ...o, logo: "", showLogo: false }))}>Remove logo</button>}
              </div>
            </div>
          ) : (
            <div className="field mt12">
              <label htmlFor="lbl-text">Brand name to print</label>
              <input id="lbl-text" className="input" maxLength={40} placeholder="e.g. Shree Handicrafts" value={v.brandText}
                onChange={(e) => { const t = e.target.value; setV((o) => ({ ...o, brandText: t, showLogo: !!t.trim() })); setState("idle"); }} />
              <span className="tiny muted">Up to 40 letters. Long names go on two lines.</span>
              {/[^\x20-\x7E\xA0-\xFF‘’“”–—₹]/.test(v.brandText) && <span className="tiny t-debit" role="alert">Only English letters can be printed as text. For Hindi or symbols, upload your name as a logo picture.</span>}

              <span className="small mt12" id="lbl-font">Font style</span>
              <div className="row wrap" style={{ gap: 8 }} role="group" aria-labelledby="lbl-font">
                {BRAND_FONTS.map((x) => (
                  <button key={x.key} type="button" className={`btn btn-sm ${v.brandFont === x.key ? "btn-orange" : "btn-outline"}`} aria-pressed={v.brandFont === x.key} onClick={() => set("brandFont", x.key)}><span style={{ fontFamily: x.css }}>{x.name}</span></button>
                ))}
              </div>
              <div className="row wrap mt8" style={{ gap: 8 }} role="group" aria-label="Text style">
                {styleButtons.map(([k, n, css]) => (
                  <button key={k} type="button" className={`btn btn-sm ${v[k] ? "btn-orange" : "btn-outline"}`} aria-pressed={v[k]} onClick={() => set(k, !v[k])}><span style={css}>{n}</span></button>
                ))}
              </div>

              <span className="small mt12" id="lbl-color">Colour</span>
              <div className="row wrap" style={{ gap: 8, alignItems: "center" }} role="group" aria-labelledby="lbl-color">
                {COLORS.map(([c, n]) => (
                  <button key={c} type="button" title={n} aria-label={n} aria-pressed={v.brandColor === c} onClick={() => set("brandColor", c)}
                    style={{ width: 28, height: 28, padding: 0, borderRadius: "50%", background: c, border: "2px solid #fff", boxShadow: v.brandColor === c ? "0 0 0 2px var(--orange)" : "0 0 0 1px var(--line)", cursor: "pointer" }} />
                ))}
                <label className="small row" style={{ gap: 6, alignItems: "center" }}>
                  <input type="color" value={v.brandColor} onChange={(e) => set("brandColor", e.target.value)} style={{ width: 36, height: 28, padding: 0, border: "1px solid var(--line)", borderRadius: 6, background: "#fff", cursor: "pointer" }} /> Any colour
                </label>
              </div>
              {tooLight(v.brandColor) && <span className="tiny t-debit" role="alert">This colour is very light and will be hard to read on the white label.</span>}
              <span className="tiny muted">Colour prints on A4 labels with a colour printer. Thermal labels always print in black.</span>
            </div>
          )}

          <div className="row wrap mt12" style={{ gap: 8, alignItems: "center" }}>
            <label className="small" htmlFor="lbl-size">Size in the box</label>
            <div className="row" style={{ gap: 8, alignItems: "center", flex: "1 1 260px", maxWidth: 420 }}>
            <button type="button" className="btn btn-sm btn-outline" aria-label="Smaller" disabled={pct <= BRAND_SCALE_MIN} onClick={() => setPct(pct - 5)}>−</button>
            <input id="lbl-size" type="range" min={BRAND_SCALE_MIN} max={BRAND_SCALE_MAX} step={1} value={pct} aria-valuetext={`${pct}%`} onChange={(e) => setPct(Number(e.target.value))} style={{ flex: 1, minWidth: 0, accentColor: "var(--orange)" }} />
            <button type="button" className="btn btn-sm btn-outline" aria-label="Bigger" disabled={pct >= BRAND_SCALE_MAX} onClick={() => setPct(pct + 5)}>+</button>
            <b className="small" style={{ minWidth: 42 }}>{pct}%</b>
            </div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setV((o) => ({ ...o, ...(o.brandMode === "text" ? PLAIN : { brandScale: 100 }) })); setState("idle"); }}>Reset</button>
          </div>
          <label className="check small mt12"><input type="checkbox" checked={v.bigLogo} disabled={!active} onChange={(e) => set("bigLogo", e.target.checked)} /> Bigger logo area (wider and taller space at the top of the label)</label>
          <div className="lbl-near" aria-hidden="true">{topRow}</div>
          <label className="check small mt12"><input type="checkbox" checked={v.showLogo} disabled={v.brandMode === "logo" ? !v.logo : !v.brandText.trim()} onChange={(e) => set("showLogo", e.target.checked)} /> Print my {v.brandMode === "logo" ? "logo" : "brand name"} on labels</label>
          {v.brandMode === "logo" && <p className="tiny muted mt8">PNG, JPG or WebP. A wide logo on a white or transparent background prints best. On thermal printers it prints in black and white.</p>}
          {logoErr && <p className="small t-debit" role="alert">{logoErr}</p>}
        </section>

        <section className="card" style={{ padding: 18 }} aria-labelledby="lbl-fields">
          <b id="lbl-fields" className="small">What prints on your label</b>
          <p className="tiny muted" style={{ margin: "4px 0 10px" }}>Untick anything you do not want on the parcel, then save. The AWB barcode, the delivery address and PREPAID / COD always print, because the courier needs them.</p>
          <div style={{ display: "grid", gap: 10 }}>
            {LABEL_PRINT_FIELDS.map((x) => {
              const off = x.key === "orderBarcode" && !v.printFields.orderNumber; // the barcode holds the order number
              return (
                <div key={x.key}>
                  <label className="check small"><input type="checkbox" checked={v.printFields[x.key] && !off} disabled={off} onChange={(e) => set("printFields", { ...v.printFields, [x.key]: e.target.checked })} /> {x.name}</label>
                  {x.hint && <div className="tiny muted" style={{ marginLeft: 26 }}>{x.hint}</div>}
                </div>
              );
            })}
          </div>
          {!v.printFields.address && <p className="tiny t-debit mt8" role="status">Without the return address, an undelivered parcel can only come back through the courier&apos;s own booking record.</p>}
        </section>

        <section className="card" style={{ padding: 18 }}>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="b small mb8">Default label format</legend>
            <div className="grid2" style={{ gap: 8 }}>
              {LABEL_FORMATS.map((x) => (
                <label key={x.key} className={`card check small${v.format === x.key ? " on" : ""}`} style={{ padding: 10, borderColor: v.format === x.key ? "var(--orange)" : undefined }}>
                  <input type="radio" name="fmt" checked={v.format === x.key} onChange={() => set("format", x.key)} /> {x.name}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="tiny muted mt8">{PRINT_HINT} You can pick another format each time you download.</p>
        </section>

        <div className="row" style={{ gap: 10, alignItems: "center" }}>
          <button type="button" className="btn btn-orange" disabled={state === "saving"} onClick={save}>{state === "saving" ? "Saving…" : "Save label settings"}</button>
          {state === "saved" && <span className="small t-credit" role="status">Saved. New label downloads use {f.name}{active ? (shownText ? " with your brand name" : " with your logo") : ""}.</span>}
          {state === "error" && <span className="small t-debit" role="alert">{err}</span>}
        </div>
      </div>

      <section className="card" style={{ padding: 14 }} aria-label="Label preview">
        <b className="small">Top of your label</b>
        {topRow}
        <p className="tiny muted mt8">{whiteLabel ? "Only your brand and the courier's logo print on your labels." : active ? `Your ${shownText ? "brand name" : "logo"} is the main mark; Vishwaship stays small at the side.` : "Upload your logo or type your brand name to put it here in place of the Vishwaship logo."}</p>
        <b className="small" style={{ display: "block", marginTop: 12 }}>See the full sample label</b>
        <div className="row wrap mt8" style={{ gap: 8 }}>
          <button type="button" className="btn btn-sm btn-outline" disabled={preview.busy} onClick={() => openPreview("thermal_4x6")}>Open preview · Thermal 4 × 6</button>
          <button type="button" className="btn btn-sm btn-outline" disabled={preview.busy} onClick={() => openPreview("a4_4up")}>Open preview · A4</button>
          <button type="button" className="btn btn-sm btn-outline" disabled={preview.busy} onClick={() => openPreview("full_4x6")}>Full details · Thermal 4 × 6</button>
          <button type="button" className="btn btn-sm btn-outline" disabled={preview.busy} onClick={() => openPreview("full_a4_4up")}>Full details · A4</button>
        </div>
        <p className="tiny muted mt8">Opens in a new tab with a sample order{!active ? " (no logo or brand name switched on yet)" : ""}. Save to use it on your real labels.</p>
        {preview.error && <p className="small t-debit mt8" role="alert">{preview.error}</p>}
        <ul className="tiny muted" style={{ margin: "10px 0 0", paddingLeft: 18, display: "grid", gap: 3 }}>
          <li>The courier&apos;s barcodes, the AWB and the delivery address always stay as the courier needs them</li>
          <li>A4 (4 labels per sheet) or thermal 4 × 6 in; one label per carton, plus the shipment document for LR (B2B)</li>
          <li>If a courier barcode cannot be read, the courier&apos;s own label is included instead, so nothing is ever guessed (your choices above do not apply to it)</li>
        </ul>
      </section>
    </div>
  );
}
