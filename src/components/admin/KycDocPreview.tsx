"use client";
import { useEffect, useState } from "react";

/** A KYC document shown on the page itself (owner 2026-12-10): photos as a picture, PDFs in a frame. Click a photo to see it large, on the same page. */
export function KycDocPreview({ src, mime, label }: { src: string; mime: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  if (mime === "application/pdf") return <iframe className="kyc-pdf" src={`${src}#toolbar=0&view=FitH`} title={label} />;
  if (broken) return <div className="kyc-missing small muted">This file could not be loaded. Reload the page; if it still fails, upload it again.</div>;
  return (
    <>
      <button type="button" className="kyc-thumb" onClick={() => setOpen(true)} title="Click to enlarge" aria-label={`Enlarge ${label}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={label} onError={() => setBroken(true)} />
      </button>
      {open && (
        <div className="kyc-zoom" role="dialog" aria-modal="true" aria-label={label} onClick={() => setOpen(false)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={label} />
          <button type="button" className="btn btn-sm kyc-zoom-x" onClick={() => setOpen(false)}>Close ✕</button>
        </div>
      )}
    </>
  );
}
