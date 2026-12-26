"use client";
import { ChevronDown, Eye, EyeOff } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { type LiteMargin, marginOn } from "@/lib/franchise-lite";
import { formatINR } from "@/lib/money";

/**
 * Franchise Lite (owner 2026-12-26). The account adds its margin; every rate it sees has the margin inside. What it pays
 * us and what it earns stay hidden until it opens the breakup, so a screenshot for its customer never shows them.
 * Hidden parts are not drawn at all, and nothing on the closed screen says that there is a margin.
 */
type State = { margin: LiteMargin; setMargin: (m: LiteMargin) => void } | null;
const Ctx = createContext<State>(null);

export function LiteProvider({ margin, children }: { margin: LiteMargin | null; children: ReactNode }) {
  const [m, setMargin] = useState(margin);
  const bps = margin?.bps, flat = margin?.flatPaise;
  useEffect(() => { setMargin(bps == null || flat == null ? null : { bps, flatPaise: flat }); }, [bps, flat]);
  const v = useMemo(() => (m ? { margin: m, setMargin } : null), [m]);
  return <Ctx.Provider value={v}>{children}</Ctx.Provider>;
}

/** Outside Franchise Lite `price` returns our price unchanged. */
export function useLite() {
  const s = useContext(Ctx);
  return { on: !!s, margin: s?.margin ?? null, setMargin: s?.setMargin, marginOf: (p: number) => (s ? marginOn(p, s.margin) : 0), price: (p: number) => (s ? p + marginOn(p, s.margin) : p) };
}

const row = { display: "flex", justifyContent: "space-between", gap: 12 } as const;
const box = { display: "grid", gap: 6, marginTop: 8, padding: "10px 12px", borderRadius: 10, background: "#F4F7FC", border: "1px solid #DCE4F0", color: "#051C46", fontSize: 13 } as const;

function Toggle({ open, onClick, label = "Price breakup" }: { open: boolean; onClick: () => void; label?: string }) {
  return (
    <button type="button" aria-expanded={open} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onClick(); }}
      style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32, padding: "4px 0", border: 0, background: "none", color: "#0057B8", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
      {open ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}{open ? "Hide" : label}{!open && <ChevronDown size={14} aria-hidden />}
    </button>
  );
}

function Split({ payable, margin }: { payable: number; margin: number }) {
  return <>
    <span style={row}><span>You pay Vishwaship</span><b>{formatINR(payable)}</b></span>
    <span style={row}><span>Your margin</span><b style={{ color: "#15803d" }}>+ {formatINR(margin)}</b></span>
    <span style={{ ...row, borderTop: "1px solid #DCE4F0", paddingTop: 6 }}><b>Your customer pays</b><b>{formatINR(payable + margin)}</b></span>
  </>;
}

/** Breakup of one rate: what the account pays us, its margin, the price for its customer. Closed at first. */
export function LiteBreakup({ payable, fod, lines, gst }: { payable: number; fod?: boolean; lines?: Array<{ label: string; sellPreTax: number }>; gst?: number }) {
  const lite = useLite();
  const [open, setOpen] = useState(false);
  if (!lite.on) return null;
  return (
    <span style={{ display: "block" }}>
      <Toggle open={open} onClick={() => setOpen(!open)} />
      {open && (
        <span style={box}>
          {fod ? <span>The receiver pays this freight straight to the courier, so your margin is not added to it.</span> : <Split payable={payable} margin={lite.marginOf(payable)} />}
          {lines && lines.length > 0 && <>
            <span style={{ marginTop: 4, fontSize: 12, color: "#5b6779" }}>{fod ? "Courier charges" : "What Vishwaship charges you"}</span>
            {lines.map((l, i) => <span key={i} style={{ ...row, fontSize: 12 }}><span>{l.label}</span><span>{formatINR(l.sellPreTax)}</span></span>)}
            {gst != null && <span style={{ ...row, fontSize: 12 }}><span>GST</span><span>{formatINR(gst)}</span></span>}
          </>}
        </span>
      )}
    </span>
  );
}

/** A booked shipment: the price with its margin on top, the split and our charges only after opening. */
export function LiteReveal({ totalPaise, marginPaise, children }: { totalPaise: number; marginPaise: number; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div style={{ fontSize: 24, fontWeight: 700, color: "#051C46" }}>{formatINR(totalPaise)}</div>
      <div className="tiny muted">incl. GST</div>
      <Toggle open={open} onClick={() => setOpen(!open)} />
      {open && <><div style={{ ...box, marginBottom: 12 }}><Split payable={totalPaise - marginPaise} margin={marginPaise} /></div>{children}</>}
    </div>
  );
}

/** A page with the account's own Vishwaship prices: closed on Franchise Lite accounts until opened. */
export function LiteGate({ text, children }: { text: string; children: ReactNode }) {
  const lite = useLite();
  const [open, setOpen] = useState(false);
  if (!lite.on) return <>{children}</>;
  return <>
    <div className="card mb12" style={{ padding: "12px 16px" }}><span className="small">{text}</span><br /><Toggle open={open} onClick={() => setOpen(!open)} label="Open" /></div>
    {open && children}
  </>;
}
