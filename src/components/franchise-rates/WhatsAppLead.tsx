"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, ShieldCheck, X } from "lucide-react";
import { OPEN_CHAT_EVENT, PAY_LABEL, RATE_CHECK_EVENT, type RateCheck } from "./LandingCalculator";

const KEY = "vs-wa-lead";

function WaIcon({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" fill="currentColor">
      <path d="M16 3C8.8 3 3 8.7 3 15.8c0 2.5.7 4.9 2 7L3 29l6.4-2c2 1.1 4.3 1.7 6.6 1.7 7.2 0 13-5.7 13-12.8S23.2 3 16 3zm0 23.4c-2.1 0-4.1-.6-5.9-1.7l-.4-.3-3.8 1.2 1.2-3.7-.3-.4c-1.2-1.8-1.8-3.8-1.8-5.9C5 9.9 9.9 5.2 16 5.2s11 4.7 11 10.6-4.9 10.6-11 10.6zm6-7.9c-.3-.2-2-1-2.3-1.1-.3-.1-.5-.2-.8.2l-1 1.3c-.2.2-.4.3-.7.1-.3-.2-1.4-.5-2.7-1.7-1-.9-1.7-2-1.9-2.3-.2-.3 0-.5.1-.7l.5-.6c.2-.2.2-.4.3-.6.1-.2 0-.5 0-.6l-1-2.5c-.3-.7-.6-.6-.8-.6h-.7c-.2 0-.6.1-.9.4-.3.3-1.2 1.2-1.2 2.9s1.2 3.3 1.4 3.6c.2.2 2.4 3.7 5.9 5.1 2.9 1.1 3.5.9 4.1.9.6-.1 2-.8 2.3-1.6.3-.8.3-1.5.2-1.6-.1-.2-.3-.3-.6-.4z" />
    </svg>
  );
}

/**
 * Floating WhatsApp button: a one-step sheet (name + WhatsApp number) saves the visitor as a CRM lead with the rate they
 * checked and the ad they came from, then opens WhatsApp with the route already typed. Remembered on this browser.
 */
export function WhatsAppLead({ waNumber }: { waNumber: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string>>({});
  const [nudge, setNudge] = useState(false);
  const last = useRef<RateCheck | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? "null"); if (s) { setName(s.name ?? ""); setMobile(s.mobile ?? ""); } } catch { /* ignore */ }
    const onCheck = (e: Event) => { last.current = (e as CustomEvent<RateCheck>).detail; setNudge(true); };
    const onOpen = () => setOpen(true);
    window.addEventListener(RATE_CHECK_EVENT, onCheck);
    window.addEventListener(OPEN_CHAT_EVENT, onOpen);
    const t = setTimeout(() => setNudge(true), 9000);
    return () => { window.removeEventListener(RATE_CHECK_EVENT, onCheck); window.removeEventListener(OPEN_CHAT_EVENT, onOpen); clearTimeout(t); };
  }, []);
  useEffect(() => {
    if (!open) return;
    setTimeout(() => nameRef.current?.focus(), 250);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  function waUrl() {
    const c = last.current;
    const text = c
      ? `Hi Vishwaship, I'm ${name.trim()}. I checked rates from ${c.origin} to ${c.dest} for ${c.weightKg} kg (${PAY_LABEL[c.pay]}${c.pay === "cod" ? ` ₹${c.codAmount}` : ""})${c.cheapest ? ` (lowest ${c.cheapest})` : ""}. Please help me start shipping.`
      : `Hi Vishwaship, I'm ${name.trim()}. I want to know your shipping rates.`;
    return `https://wa.me/${waNumber}?text=${encodeURIComponent(text)}`;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const m = mobile.replace(/\D/g, "").replace(/^(91|0)(?=[6-9]\d{9}$)/, "");
    const f: Record<string, string> = {};
    if (name.trim().length < 2) f.name = "Enter your name.";
    if (!/^[6-9]\d{9}$/.test(m)) f.mobile = "Enter a valid 10-digit mobile number.";
    setErr(f);
    if (Object.keys(f).length) return;
    // phones: WhatsApp opens in the app from this tab; desktop: a new tab opened inside the tap (pop-up blockers),
    // pointed at WhatsApp Web once the lead is saved
    const win = window.matchMedia("(pointer: coarse)").matches ? null : window.open("about:blank", "_blank");
    setBusy(true);
    const q = new URLSearchParams(window.location.search);
    const c = last.current;
    try {
      localStorage.setItem(KEY, JSON.stringify({ name: name.trim(), mobile: m }));
      // keepalive: the save finishes even after the page leaves for WhatsApp; never keep the visitor waiting > 2.5 s
      const save = fetch("/api/franchise-rate-list/lead/", {
        method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
        body: JSON.stringify({
          name: name.trim(), mobile: m, origin: c?.origin, dest: c?.dest, weightKg: c?.weightKg, pay: c?.pay, codAmount: c?.codAmount, cheapest: c?.cheapest,
          utmSource: q.get("utm_source"), utmCampaign: q.get("utm_campaign"), utmContent: q.get("utm_content"), fbclid: q.get("fbclid"),
        }),
      }).catch(() => null);
      await Promise.race([save, new Promise((r) => setTimeout(r, 2500))]);
      const fbq = (window as unknown as { fbq?: (...a: unknown[]) => void }).fbq;
      fbq?.("track", "Lead", { content_name: "Check Shipping Rates — WhatsApp" });
    } catch { /* the chat still opens; staff see the number on WhatsApp */ }
    const url = waUrl();
    if (win && !win.closed) win.location.href = url; else window.location.href = url;
    setBusy(false); setOpen(false);
  }

  return (
    <>
      <button type="button" className={`wl-fab${nudge && !open ? " nudge" : ""}`} onClick={() => setOpen(true)} aria-label="Chat with us on WhatsApp">
        <span className="wl-ring" aria-hidden="true" />
        <WaIcon />
        {nudge && !open && <span className="wl-tip">Chat with our team</span>}
      </button>
      {open && (
        <div className="wl-back" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <form className="wl-sheet" role="dialog" aria-modal="true" aria-labelledby="wl-h" onSubmit={submit} noValidate>
            <button type="button" className="wl-x" onClick={() => setOpen(false)} aria-label="Close"><X size={20} /></button>
            <span className="wl-av"><WaIcon size={26} /></span>
            <h3 id="wl-h">Talk to our team on WhatsApp</h3>
            <p>Our team replies in minutes, 24x7. {last.current ? <>We’ll share the rates you just checked.</> : <>Get the best rate for your shipments.</>}</p>
            <label className={err.name ? "bad" : ""}><span>Your name</span>
              <input ref={nameRef} autoComplete="name" value={name} onChange={(e) => setName(e.target.value.slice(0, 80))} placeholder="Full name" />
              {err.name && <em>{err.name}</em>}
            </label>
            <label className={err.mobile ? "bad" : ""}><span>WhatsApp number</span>
              <div className="wl-ph"><b>+91</b><input inputMode="tel" autoComplete="tel-national" value={mobile} onChange={(e) => setMobile(e.target.value.replace(/[^\d+ ]/g, "").slice(0, 14))} placeholder="10-digit mobile" /></div>
              {err.mobile && <em>{err.mobile}</em>}
            </label>
            <button className="wl-go" type="submit" disabled={busy}>{busy ? <Loader2 size={18} className="lc-spin" /> : <WaIcon size={20} />} Continue to WhatsApp</button>
            <small className="wl-safe"><ShieldCheck size={13} aria-hidden="true" /> We only use your number to help you ship.</small>
          </form>
        </div>
      )}
    </>
  );
}
