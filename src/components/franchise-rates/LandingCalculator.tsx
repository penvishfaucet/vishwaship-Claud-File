"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Clock, IndianRupee, Loader2, MapPin, MessageCircle, Package, Scale, Search, Sparkles, Wallet } from "lucide-react";
import { B2B_ABOVE_KG, modeForKg } from "@/lib/landing-rates";

type Pay = "prepaid" | "cod" | "fod";
type Line = { code: string; label: string; sellPreTax: number };
type Offer = {
  carrierCode: string; carrierName: string; serviceName: string; mode: "B2C" | "B2B"; etaDays: number | null; chargeableWeightGrams: number;
  total: number; sellingSubtotal: number; gst: number; lines: Line[]; payer: { sender: number; receiver: number }; partnerCode: string | null;
};
type Pin = { city: string; state: string; locality: string | null } | null;
type Result = { mode: "B2C" | "B2B"; pay: Pay; offers: Offer[]; empty: { message: string } | null; pins: { origin: Pin; dest: Pin } };
type Asked = { kg: number; pay: Pay; cod: number };

export type RateCheck = { origin: string; dest: string; weightKg: number; pay: Pay; codAmount: number; cheapest: string | null };
/** Fired on window after every successful check; the WhatsApp button attaches it to the lead. */
export const RATE_CHECK_EVENT = "vs-rate-check";
/** Fired to open the WhatsApp lead sheet from anywhere on the page. */
export const OPEN_CHAT_EVENT = "vs-open-chat";

export const rupees = (paise: number) => { const d = Math.round(paise) % 100 ? 2 : 0; return `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: d })}`; };
export const PAY_LABEL: Record<Pay, string> = { prepaid: "Prepaid", cod: "COD", fod: "FOD" };
const STORE = "vs-check-rates";

/**
 * Check Shipping Rates: pickup PIN, delivery PIN, weight and payment (Prepaid / COD / FOD) → every courier partner's
 * price, the courier's own COD / FOD charges included. ≤15 kg B2C, above B2B; FOD only above 15 kg.
 */
export function LandingCalculator({ link, custom, defaultOrigin, logos, signUpHref }: { link?: string; /** customised rate list link: that account's own prices */ custom?: string; /** pickup PIN filled in at the start */ defaultOrigin?: string; logos: Record<string, string>; signUpHref: string }) {
  const [origin, setOrigin] = useState(defaultOrigin ?? "");
  const [dest, setDest] = useState("");
  const [weight, setWeight] = useState("");
  const [pay, setPay] = useState<Pay>("prepaid");
  const [cod, setCod] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [res, setRes] = useState<Result | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const out = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const s = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
      if (s) { setOrigin(s.origin ?? ""); setDest(s.dest ?? ""); setWeight(s.weight ?? ""); setPay(s.pay ?? "prepaid"); setCod(s.cod ?? ""); }
    } catch { /* ignore */ }
  }, []);

  const kg = Number(weight);
  const mode = kg > 0 ? modeForKg(kg) : null;
  const fodOk = mode === "B2B";
  // FOD is B2B only: a lighter parcel falls back to Prepaid
  useEffect(() => { if (pay === "fod" && kg > 0 && !fodOk) setPay("prepaid"); }, [pay, kg, fodOk]);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    const codRs = Number(cod);
    const f: Record<string, string> = {};
    if (!/^[1-9]\d{5}$/.test(origin)) f.origin = "Enter a valid 6-digit pincode.";
    if (!/^[1-9]\d{5}$/.test(dest)) f.dest = "Enter a valid 6-digit pincode.";
    if (!(kg > 0)) f.weightKg = "Enter the weight in kg.";
    else if (kg > 5000) f.weightKg = "Maximum 5,000 kg.";
    if (pay === "cod" && !(codRs > 0)) f.codAmount = "Enter the COD amount to collect.";
    else if (pay === "cod" && codRs > 500000) f.codAmount = "Maximum ₹5,00,000.";
    setFields(f); setErr(null);
    if (Object.keys(f).length) return;
    setBusy(true); setRes(null); setShowAll(false); setOpen(null);
    try { sessionStorage.setItem(STORE, JSON.stringify({ origin, dest, weight, pay, cod })); } catch { /* ignore */ }
    const a: Asked = { kg, pay, cod: pay === "cod" ? codRs : 0 };
    try {
      const r = await fetch(`/api/franchise-rate-list/check/${custom ? `?custom=${encodeURIComponent(custom)}` : link ? `?link=${encodeURIComponent(link)}` : ""}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin, dest, weightKg: kg, pay, ...(pay === "cod" ? { codAmount: codRs } : {}) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setFields(j?.error?.fields ?? {});
        setErr(j?.error?.message ?? "Something went wrong. Please try again.");
        return;
      }
      setRes(j as Result); setAsked(a);
      const best = [...(j as Result).offers].sort((a, b) => a.total - b.total)[0]; // the cheapest (list order: Velocity first)
      window.dispatchEvent(new CustomEvent<RateCheck>(RATE_CHECK_EVENT, { detail: { origin, dest, weightKg: kg, pay, codAmount: a.cod, cheapest: best ? `${rupees(best.total)} (${best.carrierName})` : null } }));
      requestAnimationFrame(() => out.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch {
      setErr("Network problem. Please check your connection and try again.");
    } finally { setBusy(false); }
  }

  const pinLabel = (p: Pin) => (p ? `${p.city}, ${p.state}` : null);
  const list = res?.offers ?? [];
  const shown = showAll ? list : list.slice(0, 6);
  const PAYS: Array<[Pay, string, string]> = [
    ["prepaid", "Prepaid", "You pay freight"],
    ["cod", "COD", "Courier collects cash"],
    ["fod", "FOD", fodOk ? "Receiver pays freight" : `Above ${B2B_ABOVE_KG} kg only`],
  ];

  return (
    <div className="lc">
      <form className="lc-form" onSubmit={check} noValidate>
        <label className={`lc-f${fields.origin ? " bad" : ""}`}>
          <span><MapPin size={15} aria-hidden="true" /> Pickup pincode</span>
          <input inputMode="numeric" autoComplete="postal-code" maxLength={6} placeholder="e.g. 249401" value={origin}
            onChange={(e) => setOrigin(e.target.value.replace(/\D/g, "").slice(0, 6))} aria-invalid={!!fields.origin} />
          {fields.origin && <em>{fields.origin}</em>}
          {res?.pins.origin && !fields.origin && <small>{pinLabel(res.pins.origin)}</small>}
        </label>
        <label className={`lc-f${fields.dest ? " bad" : ""}`}>
          <span><MapPin size={15} aria-hidden="true" /> Delivery pincode</span>
          <input inputMode="numeric" maxLength={6} placeholder="e.g. 400001" value={dest}
            onChange={(e) => setDest(e.target.value.replace(/\D/g, "").slice(0, 6))} aria-invalid={!!fields.dest} />
          {fields.dest && <em>{fields.dest}</em>}
          {res?.pins.dest && !fields.dest && <small>{pinLabel(res.pins.dest)}</small>}
        </label>
        <label className={`lc-f wt${fields.weightKg ? " bad" : ""}`}>
          <span><Scale size={15} aria-hidden="true" /> Weight (kg)</span>
          <input inputMode="decimal" placeholder="e.g. 0.5" value={weight}
            onChange={(e) => setWeight(e.target.value.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 7))} aria-invalid={!!fields.weightKg} />
          {fields.weightKg ? <em>{fields.weightKg}</em> : mode && <small className={`lc-mode ${mode}`}>{mode === "B2B" ? `B2B cargo rates (above ${B2B_ABOVE_KG} kg)` : `B2C parcel rates (up to ${B2B_ABOVE_KG} kg)`}</small>}
        </label>

        <div className={`lc-pay${fields.pay ? " bad" : ""}`} role="radiogroup" aria-label="Payment type">
          <span className="lc-pay-h"><Wallet size={15} aria-hidden="true" /> Payment</span>
          <div className="lc-pay-opts">
            {PAYS.map(([k, l, d]) => {
              const dis = k === "fod" && !fodOk;
              return (
                <button key={k} type="button" role="radio" aria-checked={pay === k} disabled={dis} className={pay === k ? "on" : ""} onClick={() => setPay(k)}>
                  <b>{l}</b><small>{d}</small>
                </button>
              );
            })}
          </div>
          {fields.pay && <em>{fields.pay}</em>}
        </div>

        {pay === "cod" && (
          <label className={`lc-f lc-cod${fields.codAmount ? " bad" : ""}`}>
            <span><IndianRupee size={15} aria-hidden="true" /> COD amount to collect</span>
            <div className="lc-rs"><b>₹</b><input inputMode="decimal" placeholder="e.g. 1499" value={cod}
              onChange={(e) => setCod(e.target.value.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 9))} aria-invalid={!!fields.codAmount} /></div>
            {fields.codAmount ? <em>{fields.codAmount}</em> : <small>COD charge depends on this amount</small>}
          </label>
        )}

        <button className="lc-go" type="submit" disabled={busy}>
          {busy ? <><Loader2 size={18} className="lc-spin" aria-hidden="true" /> Checking 100+ couriers…</> : <><Search size={18} aria-hidden="true" /> Check rates</>}
        </button>
      </form>
      {err && <p className="lc-err" role="alert">{err}</p>}

      <div ref={out} className="lc-out" aria-live="polite">
        {busy && <div className="lc-skel">{[0, 1, 2].map((i) => <i key={i} style={{ ["--i" as string]: i }} />)}</div>}
        {res && asked && (
          <div className="lc-res">
            <div className="lc-res-h">
              <b>{list.length ? `${list.length} courier option${list.length > 1 ? "s" : ""}` : "No rates"}</b>
              <span className={`lc-mode ${res.mode}`}>{res.mode} · {asked.kg} kg · {PAY_LABEL[asked.pay]}{asked.pay === "cod" ? ` ${rupees(asked.cod * 100)}` : ""}</span>
            </div>
            {!list.length && <p className="lc-empty">{res.empty?.message ?? "No courier service is available for this route."} <button type="button" className="lc-link" onClick={() => window.dispatchEvent(new Event(OPEN_CHAT_EVENT))}>Ask our team on WhatsApp</button></p>}
            <ul className="lc-list">
              {shown.map((o, i) => {
                const logo = logos[o.carrierCode];
                const fod = o.payer.receiver > 0;
                const isOpen = open === i;
                return (
                  <li key={`${o.carrierCode}-${o.serviceName}-${i}`} className={`lc-row${i === 0 ? " best" : ""}`} style={{ ["--i" as string]: i }}>
                    {o.total === Math.min(...list.map((x) => x.total)) && <span className="lc-best"><Sparkles size={12} aria-hidden="true" /> Cheapest</span>}
                    <span className="lc-logo">{logo ? <img src={logo} alt="" loading="lazy" /> : <Package size={20} aria-hidden="true" />}</span>
                    <span className="lc-name"><b>{o.carrierName}</b><small>{o.serviceName}{o.etaDays ? <> · <Clock size={11} aria-hidden="true" /> {o.etaDays} day{o.etaDays > 1 ? "s" : ""}</> : null}</small>{o.partnerCode && <span className="lc-code" title="Courier partner code">{o.partnerCode}</span>}</span>
                    <span className="lc-price"><b>{rupees(o.total)}</b><small>incl. GST</small></span>
                    {fod && <span className="lc-split">Receiver pays {rupees(o.payer.receiver)}{o.payer.sender > 0 ? ` · you pay ${rupees(o.payer.sender)}` : ""}</span>}
                    <button type="button" className="lc-brk-t" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i)}>
                      {isOpen ? "Hide" : "View"} breakdown <ChevronDown size={14} aria-hidden="true" style={{ transform: isOpen ? "rotate(180deg)" : undefined }} />
                    </button>
                    {isOpen && (
                      <dl className="lc-brk">
                        {o.lines.filter((l) => l.sellPreTax).map((l) => <div key={l.code}><dt>{l.label}</dt><dd>{rupees(l.sellPreTax)}</dd></div>)}
                        <div><dt>GST</dt><dd>{rupees(o.gst)}</dd></div>
                        <div className="t"><dt>Total</dt><dd>{rupees(o.total)}</dd></div>
                      </dl>
                    )}
                  </li>
                );
              })}
            </ul>
            {list.length > 6 && !showAll && <button type="button" className="lc-more" onClick={() => setShowAll(true)}>Show all {list.length} options</button>}
            {list.length > 0 && (
              <div className="lc-next">
                <button type="button" className="lc-wa" onClick={() => window.dispatchEvent(new Event(OPEN_CHAT_EVENT))}><MessageCircle size={18} aria-hidden="true" /> Get these rates on WhatsApp</button>
                <a className="lc-su" href={signUpHref}>Create free account <ArrowRight size={16} aria-hidden="true" /></a>
              </div>
            )}
            <p className="lc-note">
              {PAY_LABEL[asked.pay]} rates for one box at {asked.kg} kg{asked.pay === "cod" ? `, collecting ${rupees(asked.cod * 100)}` : ""}, the courier’s {asked.pay === "prepaid" ? "fuel and other" : asked.pay.toUpperCase()} charges included.
              The final price follows the actual weight and size at pickup.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
