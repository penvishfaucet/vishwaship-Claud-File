"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Loader2, MessageCircle, ShieldCheck } from "lucide-react";
import { b2bWhatsAppLink } from "@/lib/b2b-whatsapp";
import { START_BUSINESS, START_CHANNEL, START_VOLUME, START_WEIGHT } from "@/lib/lead-start";

const KEY = "vs-wa-lead"; // shared with the Check Shipping Rates page, so a returning visitor's name is already there
type Field = "business" | "weight" | "channel" | "volume";
type Answers = Record<Field, string>;
const STEPS: Array<{ f: Field; title: string; list: ReadonlyArray<{ k: string; label: string }>; cols: number }> = [
  { f: "business", title: "What best describes you?", list: START_BUSINESS, cols: 1 },
  { f: "weight", title: "What is your parcel weight?", list: START_WEIGHT, cols: 1 },
  { f: "channel", title: "Where do you sell your products?", list: START_CHANNEL, cols: 1 },
  { f: "volume", title: "How many shipments per month?", list: START_VOLUME, cols: 2 },
];
const TOTAL = STEPS.length + 1; // screen 0 = name + WhatsApp number, then one question per screen

/** Where the last answer takes the visitor (owner 2026-12-14): sign-up, with the Gold Plus calculator below it. */
const SIGNUP_URL = "/signup/";

/**
 * The short ad form (owner 2026-12-10): name + WhatsApp number first (the phone's autofill offers both), then one
 * question per screen where a tap picks the answer and moves on. The tap on the last answer saves a CRM lead with the
 * ad it came from, tells Meta Pixel "Lead", and goes straight to the sign-up page (owner 2026-12-14; before: WhatsApp).
 * Staff still reach the lead from Sales360 with every answer.
 * whatsapp (/b2b-whatsapp/, owner 2026-12-19): the last tap opens the owner's WhatsApp with the answers instead of sign-up.
 */
export function LeadStartForm({ whatsapp = false }: { whatsapp?: boolean }) {
  const [waLink, setWaLink] = useState("");
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [a, setA] = useState<Answers>({ business: "", weight: "", channel: "", volume: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? "null"); if (s) { setName(s.name ?? ""); setMobile(s.mobile ?? ""); } } catch { /* ignore */ }
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);
  const cleanMobile = () => mobile.replace(/\D/g, "").replace(/^(91|0)(?=[6-9]\d{9}$)/, "");

  function contactNext(e: React.FormEvent) {
    e.preventDefault();
    const f: Record<string, string> = {};
    if (name.trim().length < 2) f.name = "Please enter your name.";
    if (!/^[6-9]\d{9}$/.test(cleanMobile())) f.mobile = "Enter a valid 10-digit number.";
    setErr(f);
    if (!Object.keys(f).length) setStep(1);
  }

  function pick(f: Field, k: string) {
    if (busy) return;
    const next = { ...a, [f]: k };
    setA(next);
    if (timer.current) clearTimeout(timer.current);
    if (step < TOTAL - 1) { timer.current = setTimeout(() => setStep((s) => s + 1), 220); return; } // the option lights up, then the next question
    const missing = STEPS.findIndex((s) => !next[s.f]);
    if (missing >= 0) { setStep(missing + 1); return; }
    void send(next); // last answer: straight to sign-up, inside this tap
  }

  async function send(ans: Answers) {
    const m = cleanMobile();
    setBusy(true);
    const q = new URLSearchParams(window.location.search);
    // one id for the browser pixel event and the server event, so Meta counts the lead once
    const eventId = `lead-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    const cookie = (k: string) => document.cookie.split("; ").find((c) => c.startsWith(`${k}=`))?.slice(k.length + 1) ?? null;
    try {
      localStorage.setItem(KEY, JSON.stringify({ name: name.trim(), mobile: m }));
      // keepalive: the save finishes even after the page leaves for sign-up; never keep the visitor waiting > 1.5 s
      const save = fetch("/api/start/lead/", {
        method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
        body: JSON.stringify({
          name: name.trim(), mobile: m, ...ans,
          utmSource: q.get("utm_source"), utmMedium: q.get("utm_medium"), utmCampaign: q.get("utm_campaign"),
          utmContent: q.get("utm_content"), utmTerm: q.get("utm_term"), fbclid: q.get("fbclid"),
          page: whatsapp ? "b2b-whatsapp" : "start", eventId, fbp: cookie("_fbp"), fbc: cookie("_fbc"), pageUrl: window.location.href.slice(0, 600),
        }),
      }).catch(() => null);
      await Promise.race([save, new Promise((r) => setTimeout(r, whatsapp ? 3000 : 1500))]);
      const fbq = (window as unknown as { fbq?: (...x: unknown[]) => void }).fbq;
      fbq?.("track", whatsapp ? "CompleteRegistration" : "Lead", { content_name: whatsapp ? "B2B WhatsApp" : "Short lead form", content_category: ans.business, shipments: ans.volume }, { eventID: eventId });
    } catch { /* sign-up still opens; the lead is retried by nobody, but the visitor is not stuck */ }
    if (whatsapp) {
      const link = b2bWhatsAppLink({ name: name.trim(), mobile: m, business: ans.business, weight: ans.weight, channel: ans.channel, volume: ans.volume });
      setBusy(false); setWaLink(link); // the button stays on the page in case WhatsApp did not open by itself
      window.location.href = link;
      return;
    }
    window.location.href = SIGNUP_URL;
  }

  if (waLink) return (
    <div className="ls-form ls-done" role="status">
      <span className="ls-tick" aria-hidden="true">✓</span>
      <p className="ls-h">Details mil gayi. WhatsApp khul raha hai</p>
      <p className="ls-sub">WhatsApp par message likha hua milega, bas Send dabaiye. Nahi khula? Neeche wala button dabaiye.</p>
      <a className="ls-go" href={waLink}><MessageCircle size={20} aria-hidden /> Open WhatsApp</a>
    </div>
  );
  const q = step > 0 ? STEPS[step - 1] : null;
  return (
    <form className="ls-form" onSubmit={contactNext} noValidate>
      <div className="ls-top">
        {step > 0 && !busy ? <button type="button" className="ls-back" onClick={() => setStep(step - 1)} aria-label="Previous question"><ArrowLeft size={18} /></button> : <span className="ls-back ghost" aria-hidden="true" />}
        <div className="ls-bar" role="progressbar" aria-valuemin={1} aria-valuemax={TOTAL} aria-valuenow={step + 1}><i style={{ width: `${((step + 1) / TOTAL) * 100}%` }} /></div>
        <span className="ls-count">{step + 1}/{TOTAL}</span>
      </div>
      {q ? (
        <fieldset className="ls-q" key={q.f} disabled={busy}>
          <legend>{q.title}</legend>
          <div className="ls-chips" style={{ gridTemplateColumns: `repeat(${q.cols}, minmax(0, 1fr))` }}>
            {q.list.map((o) => (
              <button key={o.k} type="button" className={a[q.f] === o.k ? "on" : ""} aria-pressed={a[q.f] === o.k} onClick={() => pick(q.f, o.k)}>{o.label}</button>
            ))}
          </div>
          {busy && <p className="ls-opening"><Loader2 size={18} className="ls-spin" /> {whatsapp ? "Opening WhatsApp..." : "Opening sign-up..."}</p>}
          {step === TOTAL - 1 && !busy && <small className="ls-safe"><ArrowRight size={13} aria-hidden="true" /> {whatsapp ? "WhatsApp opens with your details after this answer." : "Your free account sign-up opens after this answer."}</small>}
        </fieldset>
      ) : (
        <div className="ls-q" key="contact">
          <p className="ls-h">Where should we send your rates?</p>
          <label className={`ls-in${err.name ? " bad" : ""}`}><span>Your name</span>
            <input name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value.slice(0, 80))} placeholder="Full name" />
            {err.name && <em>{err.name}</em>}
          </label>
          <label className={`ls-in${err.mobile ? " bad" : ""}`}><span>WhatsApp number</span>
            <div className="ls-ph"><b>+91</b><input name="tel" type="tel" inputMode="tel" autoComplete="tel-national" value={mobile} onChange={(e) => setMobile(e.target.value.replace(/[^\d+ ]/g, "").slice(0, 14))} placeholder="10-digit mobile" /></div>
            {err.mobile && <em>{err.mobile}</em>}
          </label>
          <button className="ls-go next" type="submit">Continue <ArrowRight size={20} /></button>
          <small className="ls-safe"><ShieldCheck size={13} aria-hidden="true" /> We only use your number to help you ship.</small>
        </div>
      )}
    </form>
  );
}
