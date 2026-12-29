"use client";
import { useRef, useState } from "react";
import { FileUp, Loader2, Zap } from "lucide-react";
import type { ScanResult } from "@/lib/invoice-scan";

const MAX = 5 * 1024 * 1024, PHOTO_MAX = 25 * 1024 * 1024;

/** Phone photos are made smaller before sending (faster, and under the 5 MB limit). Any problem → the original file. */
async function shrink(f: File): Promise<File> {
  if (!f.type.startsWith("image/") || f.size < 1024 * 1024) return f;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
    const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement("canvas");
    cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    const g = cv.getContext("2d");
    if (!g) return f;
    g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close();
    const b = await new Promise<Blob | null>((r) => cv.toBlob(r, "image/jpeg", 0.88));
    return b && b.size < f.size ? new File([b], f.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : f;
  } catch { return f; }
}

/** Create Order: upload the bill and the form fills itself (owner 2026-12-29). The file is also kept as the invoice copy. */
export function InvoiceAutofill({ onFill }: { onFill: (s: ScanResult, file: File) => void }) {
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<{ name: string; check: string[]; cod: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function read(f: File | undefined) {
    if (!f || busy) return;
    setErr(null); setRes(null);
    const photo = f.type.startsWith("image/");
    if (f.size > (photo ? PHOTO_MAX : MAX)) { setErr(photo ? "The photo is too big. Please upload one under 25 MB." : "The PDF is too big. Please upload one up to 5 MB."); return; }
    setBusy(true);
    try {
      const small = await shrink(f);
      if (small.size > MAX) throw new Error("The photo is too big. Please upload one under 5 MB.");
      const fd = new FormData(); fd.set("file", small);
      const r = await fetch("/api/portal/orders/scan-invoice", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.scan) throw new Error(j.error?.message ?? "We could not read this invoice right now. Try again, or fill the details yourself.");
      const s = j.scan as ScanResult;
      onFill(s, small);
      setRes({ name: f.name, check: s.check, cod: s.cashOnDelivery });
    } catch (e) { setErr(e instanceof TypeError ? "No connection. Please check your internet and try again." : (e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <section className={`inv-fill${drag ? " drag" : ""}`} aria-labelledby="inv-fill-h" aria-busy={busy}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); void read(e.dataTransfer.files?.[0]); }}>
      <div className="inv-fill-row">
        <div>
          <h2 id="inv-fill-h">Autofill from invoice <span className="inv-fill-tag"><Zap size={12} aria-hidden /> Fastest</span></h2>
          <p className="small muted">Upload your bill and we fill the receiver, products and invoice details.</p>
        </div>
        <div className="inv-fill-act">
          <button type="button" className="btn btn-navy" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <><Loader2 size={16} className="inv-spin" aria-hidden /> Reading invoice…</> : <><FileUp size={16} aria-hidden /> {res ? "Upload another" : "Upload invoice"}</>}
          </button>
          <span className="tiny muted">PDF, JPG or PNG, up to 5 MB</span>
          <input ref={input} type="file" hidden aria-label="Invoice file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void read(f); }} />
        </div>
      </div>
      <div role="status">
        {busy && <p className="small mt8">This usually takes a few seconds. Please keep this page open.</p>}
        {res && (
          <div className="inv-fill-done small mt8">
            <b>Filled from {res.name}.</b> Please check the details before booking, above all the mobile number and PIN code.
            {res.check.length > 0 && <div className="mt4"><b>Fill or check yourself:</b> {res.check.join(", ")}</div>}
            {res.cod && <div className="mt4">This bill says Cash on Delivery. Turn on COD and enter the amount in the next step.</div>}
            <div className="mt4">Box size and weight: check them in the next step, bills often do not show them.</div>
          </div>
        )}
      </div>
      {err && <p className="err-box small mt8" role="alert">{err}</p>}
    </section>
  );
}
