"use client";
import { useEffect, useRef, useState } from "react";
import { LABEL_FORMATS } from "@/lib/org-settings";
import { PRINT_HINT } from "@/lib/order-view";

type V = { format: string; showSellerAddress: boolean; showProducts: boolean; showCodAmount: boolean; showOrderValue: boolean; showSellerPhone: boolean; showLogo: boolean; logo: string };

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
export function LabelSettings({ initial, invoiceLogo }: { initial: V; invoiceLogo?: string; carrierFormats?: Record<string, string[]> }) {
  const [v, setV] = useState<V>(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [err, setErr] = useState("");
  const [logoErr, setLogoErr] = useState("");
  const [preview, setPreview] = useState<{ url: string; loading: boolean; error: string }>({ url: "", loading: false, error: "" });
  const lastUrl = useRef("");
  const f = LABEL_FORMATS.find((x) => x.key === v.format) ?? LABEL_FORMATS[0];
  const set = <K extends keyof V>(k: K, x: V[K]) => { setV((o) => ({ ...o, [k]: x })); setState("idle"); };
  // the invoice logo can be reused when it is PNG / JPG (the label PDF cannot take WebP)
  const reusable = !!invoiceLogo && /^data:image\/(png|jpeg);base64,/.test(invoiceLogo) && invoiceLogo !== v.logo;
  const shownLogo = v.showLogo ? v.logo : "";
  const previewFormat = v.format === "a4_4up" ? "a4_4up" : "thermal_4x6";

  useEffect(() => {
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setPreview((p) => ({ ...p, loading: true, error: "" }));
      try {
        const r = await fetch("/api/portal/labels/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format: previewFormat, logo: shownLogo }), signal: ctl.signal });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message ?? "Preview not available");
        const url = URL.createObjectURL(await r.blob());
        if (lastUrl.current) URL.revokeObjectURL(lastUrl.current);
        lastUrl.current = url;
        setPreview({ url, loading: false, error: "" });
      } catch (e) {
        if ((e as Error).name !== "AbortError") setPreview((p) => ({ ...p, loading: false, error: (e as Error).message }));
      }
    }, 350);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [shownLogo, previewFormat]);
  useEffect(() => () => { if (lastUrl.current) URL.revokeObjectURL(lastUrl.current); }, []);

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
          <b id="lbl-brand" className="small">Your logo on the label</b>
          <p className="tiny muted" style={{ margin: "4px 0 10px" }}>Your logo prints large at the top of every label, so your buyer sees your brand first. The Vishwaship logo stays small at the side.</p>
          <div className="row wrap" style={{ gap: 12, alignItems: "center" }}>
            <div style={{ width: 160, height: 64, border: "1px dashed var(--line)", borderRadius: 8, background: "#fff", display: "grid", placeItems: "center", overflow: "hidden" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {v.logo ? <img src={v.logo} alt="Your logo" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} /> : <span className="tiny muted">No logo yet</span>}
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
          <label className="check small mt12"><input type="checkbox" checked={v.showLogo} disabled={!v.logo} onChange={(e) => set("showLogo", e.target.checked)} /> Print my logo on labels</label>
          <p className="tiny muted mt8">PNG, JPG or WebP. A wide logo on a white or transparent background prints best. On thermal printers it prints in black and white.</p>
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
          <p className="tiny muted mt8">{PRINT_HINT} You can pick another format each time you download. &quot;Courier&apos;s own label&quot; is the courier&apos;s file as it is, so your logo is not on it.</p>
        </section>

        <div className="row" style={{ gap: 10, alignItems: "center" }}>
          <button type="button" className="btn btn-orange" disabled={state === "saving"} onClick={save}>{state === "saving" ? "Saving…" : "Save label settings"}</button>
          {state === "saved" && <span className="small t-credit" role="status">Saved. New label downloads use {f.name}{v.showLogo && v.logo ? " with your logo" : ""}.</span>}
          {state === "error" && <span className="small t-debit" role="alert">{err}</span>}
        </div>
      </div>

      <section className="card" style={{ padding: 14 }} aria-label="Label preview">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <b className="small">Preview ({previewFormat === "a4_4up" ? "one A4 label" : "thermal 4 × 6 in"}, sample order)</b>
          {preview.loading && <span className="tiny muted">Updating…</span>}
        </div>
        {preview.error ? <p className="small t-debit mt8" role="alert">{preview.error}</p>
          : preview.url ? <iframe title="Sample label preview" src={`${preview.url}#toolbar=0&navpanes=0&view=FitH`} style={{ width: "100%", height: 560, border: "1px solid var(--line)", borderRadius: 8, marginTop: 8, background: "#fff" }} />
          : <p className="tiny muted mt8">Loading preview…</p>}
        <ul className="tiny muted" style={{ margin: "10px 0 0", paddingLeft: 18, display: "grid", gap: 3 }}>
          <li>Barcodes, AWB and addresses stay exactly as the courier needs them; only the logo area changes</li>
          <li>A4 (4 labels per sheet) or thermal 4 × 6 in; one label per carton, plus the shipment document for LR (B2B)</li>
          <li>If a courier barcode cannot be read, the courier&apos;s own label is included instead, so nothing is ever guessed</li>
        </ul>
      </section>
    </div>
  );
}
