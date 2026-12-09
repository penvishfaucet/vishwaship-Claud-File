"use client";
import { useState } from "react";
import { LABEL_FORMATS } from "@/lib/org-settings";
import { PRINT_HINT } from "@/lib/order-view";

type V = { format: string; showSellerAddress: boolean; showProducts: boolean; showCodAmount: boolean; showOrderValue: boolean; showSellerPhone: boolean; showLogo: boolean; logo: string; brandMode: "logo" | "text"; brandText: string; logoSize: "s" | "m" | "l" };
const SIZES = [["s", "Small"], ["m", "Medium"], ["l", "Large"]] as const;
/** Share of the logo cell the mark fills (same as LABEL_BRAND_SCALE on the label). */
const SCALE = { s: 0.55, m: 0.78, l: 1 } as const;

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
export function LabelSettings({ initial, invoiceLogo, businessName = "" }: { initial: V; invoiceLogo?: string; businessName?: string; carrierFormats?: Record<string, string[]> }) {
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
  const scale = SCALE[v.logoSize];

  /** Opens the sample label PDF in a new tab (as Download Label does): the tab opens on the click so it is not blocked. */
  async function openPreview(format: "a4_4up" | "thermal_4x6" | "full_a4_4up" | "full_4x6") {
    setPreview({ busy: true, error: "" });
    const win = window.open("about:blank", "_blank");
    try {
      const r = await fetch("/api/portal/labels/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format, logo: shownLogo, brandMode: v.brandMode, brandText: shownText, logoSize: v.logoSize }) });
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
    const r = await fetch("/api/portal/settings/label_settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(v) });
    if (r.ok) setState("saved"); else { setState("error"); setErr((await r.json().catch(() => ({}))).error?.message ?? "Could not save"); }
  }
  return (
    <div className="split" style={{ gap: 16, alignItems: "start" }}>
      <div style={{ display: "grid", gap: 16 }}>
        <section className="card" style={{ padding: 18 }} aria-labelledby="lbl-brand">
          <b id="lbl-brand" className="small">Your brand on the label</b>
          <p className="tiny muted" style={{ margin: "4px 0 10px" }}>Your logo or brand name prints at the top of every label, so your buyer sees your brand first. The Vishwaship logo stays small at the side.</p>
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
              <span className="tiny muted">Up to 40 letters. Printed in bold capitals; long names go on two lines.</span>
            </div>
          )}

          <div className="row wrap mt12" style={{ gap: 8, alignItems: "center" }}>
            <span className="small">Size on the label</span>
            {SIZES.map(([k, n]) => (
              <button key={k} type="button" className={`btn btn-sm ${v.logoSize === k ? "btn-orange" : "btn-outline"}`} aria-pressed={v.logoSize === k} onClick={() => set("logoSize", k)}>{n}</button>
            ))}
          </div>
          <label className="check small mt12"><input type="checkbox" checked={v.showLogo} disabled={v.brandMode === "logo" ? !v.logo : !v.brandText.trim()} onChange={(e) => set("showLogo", e.target.checked)} /> Print my {v.brandMode === "logo" ? "logo" : "brand name"} on labels</label>
          {v.brandMode === "logo" && <p className="tiny muted mt8">PNG, JPG or WebP. A wide logo on a white or transparent background prints best. On thermal printers it prints in black and white.</p>}
          {logoErr && <p className="small t-debit" role="alert">{logoErr}</p>}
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
        {/* the label's first row, as it prints: your logo large on the left, Vishwaship small beside the date */}
        <div className="mt8" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", border: "1.5px solid #111", background: "#fff", color: "#111", fontFamily: "Arial, sans-serif" }}>
          {/* the picture is drawn inside a fixed box (as on the label): it can never spill out of its cell */}
          <div style={{ borderRight: "1.5px solid #111", height: 72, position: "relative", overflow: "hidden", minWidth: 0 }}>
            <div style={{ position: "absolute", inset: 6, display: "flex", alignItems: "center", justifyContent: "center" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {shownLogo ? <img src={shownLogo} alt="Your logo" style={{ display: "block", width: `${scale * 100}%`, height: `${scale * 100}%`, objectFit: "contain" }} />
                : shownText ? <b style={{ fontSize: Math.max(9, Math.min(30, (150 / Math.max(shownText.length, 4)) * 1.6)) * scale, lineHeight: 1.05, textAlign: "center", textTransform: "uppercase", wordBreak: "break-word" }}>{shownText}</b>
                /* eslint-disable-next-line @next/next/no-img-element */
                : <img src="/brand/vishwaship-logo-transparent.png" alt="Vishwaship" style={{ display: "block", width: "90%", height: "70%", objectFit: "contain" }} />}
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateRows: "1fr 1fr" }}>
            <div style={{ borderBottom: "1.5px solid #111", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 6px", fontSize: 11 }}>
              <span>Date: {new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {active && <img src="/brand/vishwaship-logo-transparent.png" alt="Vishwaship" style={{ height: 16, width: "auto", maxWidth: "45%", objectFit: "contain" }} />}
            </div>
            <div style={{ display: "flex", alignItems: "center", padding: "0 6px", fontSize: 11, fontWeight: 700 }}>AWB: 1234567890123</div>
          </div>
        </div>
        <p className="tiny muted mt8">{active ? `Your ${shownText ? "brand name" : "logo"} is the main mark; Vishwaship stays small at the side.` : "Upload your logo or type your brand name to put it here in place of the Vishwaship logo."}</p>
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
          <li>Barcodes, AWB and addresses stay exactly as the courier needs them; only the logo area changes</li>
          <li>A4 (4 labels per sheet) or thermal 4 × 6 in; one label per carton, plus the shipment document for LR (B2B)</li>
          <li>If a courier barcode cannot be read, the courier&apos;s own label is included instead, so nothing is ever guessed</li>
        </ul>
      </section>
    </div>
  );
}
