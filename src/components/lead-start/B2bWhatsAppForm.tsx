"use client";
import { useEffect, useState } from "react";
import { Loader2, MessageCircle, ShieldCheck } from "lucide-react";
import { b2bWhatsAppLink } from "@/lib/b2b-whatsapp";

const KEY = "vs-wa-lead"; // shared with /start/, so a returning visitor's name is already there

/** Name + WhatsApp number, one tap: the lead is saved in CRM, then WhatsApp opens on the owner's number. */
export function B2bWhatsAppForm() {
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
    const eventId = `b2bwa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    const cookie = (k: string) => document.cookie.split("; ").find((c) => c.startsWith(`${k}=`))?.slice(k.length + 1) ?? null;
    try {
      localStorage.setItem(KEY, JSON.stringify({ name: name.trim(), mobile: m }));
    } catch { /* private mode */ }
    // keepalive: the save finishes even after the phone switches to WhatsApp
    const save = fetch("/api/b2b-whatsapp/lead/", {
      method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
      body: JSON.stringify({
        name: name.trim(), mobile: m,
        utmSource: q.get("utm_source"), utmMedium: q.get("utm_medium"), utmCampaign: q.get("utm_campaign"),
        utmContent: q.get("utm_content"), utmTerm: q.get("utm_term"), fbclid: q.get("fbclid"),
        eventId, fbp: cookie("_fbp"), fbc: cookie("_fbc"),
      }),
    }).catch(() => null);
    await Promise.race([save, new Promise((r) => setTimeout(r, 3000))]);
    (window as unknown as { fbq?: (...x: unknown[]) => void }).fbq?.("track", "CompleteRegistration", { content_name: "B2B WhatsApp", content_category: "b2b_cargo" }, { eventID: eventId });
    setBusy(false); setDone(true);
    window.location.href = b2bWhatsAppLink(name);
  }

  if (done) return (
    <div className="ls-form ls-done" role="status">
      <span className="ls-tick" aria-hidden="true">✓</span>
      <p className="ls-h">WhatsApp khul raha hai</p>
      <p className="ls-sub">WhatsApp nahi khula? Neeche wala button dabaiye.</p>
      <a className="ls-go" href={b2bWhatsAppLink(name)}><MessageCircle size={20} aria-hidden /> Open WhatsApp</a>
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
