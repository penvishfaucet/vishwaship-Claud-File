"use client";
import { useEffect, useState } from "react";
import { Loader2, MessageCircle, ShieldCheck } from "lucide-react";
import { b2bWhatsAppLink } from "@/lib/b2b-whatsapp";
import { startWhatsAppLink } from "@/lib/lead-start";

const KEY = "vs-wa-lead"; // shared by both pages and Check Shipping Rates, so a returning visitor's name is already there

// `event` is the goal each page's Meta ad set is locked to
const PAGES = {
  start: { api: "/api/start/lead/", id: "lead", event: "Lead", link: startWhatsAppLink, pixel: { content_name: "Short lead form" } },
  b2b: { api: "/api/b2b-whatsapp/lead/", id: "b2bwa", event: "CompleteRegistration", link: b2bWhatsAppLink, pixel: { content_name: "B2B WhatsApp", content_category: "b2b_cargo" } },
} as const;

/** Name + WhatsApp number, one tap: the lead is saved in CRM, then WhatsApp opens on the owner's number. */
export function WhatsAppLeadForm({ page }: { page: keyof typeof PAGES }) {
  const P = PAGES[page];
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? "null"); if (s) { setName(s.name ?? ""); setMobile(s.mobile ?? ""); } } catch { /* ignore */ }
  }, []);

  async function go(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const m = mobile.replace(/\D/g, "").replace(/^(91|0)(?=[6-9]\d{9}$)/, "");
    const f: Record<string, string> = {};
    if (name.trim().length < 2) f.name = "Please enter your name.";
    if (!/^[6-9]\d{9}$/.test(m)) f.mobile = "Enter a valid 10-digit number.";
    setErr(f);
    if (Object.keys(f).length) return;
    setBusy(true);
    const q = new URLSearchParams(window.location.search);
    const eventId = `${P.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    const cookie = (k: string) => document.cookie.split("; ").find((c) => c.startsWith(`${k}=`))?.slice(k.length + 1) ?? null;
    try {
      localStorage.setItem(KEY, JSON.stringify({ name: name.trim(), mobile: m }));
    } catch { /* private mode */ }
    // keepalive: the save finishes even after the phone switches to WhatsApp
    const save = fetch(P.api, {
      method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
      body: JSON.stringify({
        name: name.trim(), mobile: m,
        utmSource: q.get("utm_source"), utmMedium: q.get("utm_medium"), utmCampaign: q.get("utm_campaign"),
        utmContent: q.get("utm_content"), utmTerm: q.get("utm_term"), fbclid: q.get("fbclid"),
        eventId, fbp: cookie("_fbp"), fbc: cookie("_fbc"), pageUrl: window.location.href.slice(0, 600),
      }),
    }).catch(() => null);
    await Promise.race([save, new Promise((r) => setTimeout(r, 3000))]);
    (window as unknown as { fbq?: (...x: unknown[]) => void }).fbq?.("track", P.event, P.pixel, { eventID: eventId });
    setBusy(false); setDone(true);
    window.location.href = P.link(name);
  }

  if (done) return (
    <div className="ls-form ls-done" role="status">
      <span className="ls-tick" aria-hidden="true">✓</span>
      <p className="ls-h">WhatsApp khul raha hai</p>
      <p className="ls-sub">WhatsApp nahi khula? Neeche wala button dabaiye.</p>
      <a className="ls-go" href={P.link(name)}><MessageCircle size={20} aria-hidden /> Open WhatsApp</a>
    </div>
  );
  return (
    <form className="ls-form" onSubmit={go} noValidate>
      <p className="ls-h">WhatsApp par rate paaiye</p>
      <label className={`ls-in${err.name ? " bad" : ""}`}><span>Your name</span>
        <input name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value.slice(0, 80))} placeholder="Full name" />
        {err.name && <em>{err.name}</em>}
      </label>
      <label className={`ls-in${err.mobile ? " bad" : ""}`}><span>WhatsApp number</span>
        <div className="ls-ph"><b>+91</b><input name="tel" type="tel" inputMode="tel" autoComplete="tel-national" value={mobile} onChange={(e) => setMobile(e.target.value.replace(/[^\d+ ]/g, "").slice(0, 14))} placeholder="10-digit mobile" /></div>
        {err.mobile && <em>{err.mobile}</em>}
      </label>
      <button className="ls-go" type="submit" disabled={busy}>{busy ? <><Loader2 size={20} className="ls-spin" /> Opening WhatsApp...</> : <><MessageCircle size={20} aria-hidden /> Chat on WhatsApp</>}</button>
      <small className="ls-safe"><ShieldCheck size={13} aria-hidden="true" /> We only use your number to help you ship.</small>
    </form>
  );
}
