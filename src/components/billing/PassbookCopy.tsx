"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** Round copy button next to an AWB on the passbook card. */
export function PassbookCopy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="pbc-copy" aria-label={`Copy ${label}`} title={`Copy ${label}`}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => undefined); }}>
      {done ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      <span className="sr-only" role="status">{done ? "Copied" : ""}</span>
    </button>
  );
}
