"use client";
import { Sparkles, X } from "lucide-react";
import { useState } from "react";
import { api } from "./ui";

/** One-time "what's new" card on the store overview. Closing it is remembered for the account. */
export function DiscoverCard({ items }: { items: Array<{ text: string; href: string; cta: string }> }) {
  const [hidden, setHidden] = useState(false);
  if (hidden || !items.length) return null;
  return (
    <div className="os-discover mb12" role="region" aria-label="New in your store builder">
      <button type="button" className="os-ic x" aria-label="Hide this card" onClick={() => { setHidden(true); void api("POST", "/api/portal/store/discover"); }}><X size={16} /></button>
      <b className="row" style={{ gap: 6, alignItems: "center" }}><Sparkles size={16} color="var(--orange,#f97316)" aria-hidden /> New in your store builder</b>
      <ul className="small">{items.map((i) => <li key={i.href}>{i.text} <a className="orange" href={i.href}>{i.cta} →</a></li>)}</ul>
      <span className="tiny muted">Included in your plan at no extra cost.</span>
    </div>
  );
}
