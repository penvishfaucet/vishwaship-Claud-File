"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Boxes, ChevronDown, Clock, IndianRupee, Loader2, MapPin, MessageCircle, Package, Plus, Search, Sparkles, Trash2, Wallet } from "lucide-react";
import { B2B_ABOVE_KG, modeForKg } from "@/lib/landing-rates";
import { chargeableKg } from "@/lib/payment";
import { ParcelPicture, ParcelWeights, useDimFocus } from "@/components/ParcelSize";
import { byCustomerPrice } from "@/lib/offer-order";
import { sortForDisplay, pushLabel, pushedOffer } from "@/lib/push-courier";
import { PushBadge } from "@/components/PushBadge";

type Pay = "prepaid" | "cod" | "fod";
type Line = { code: string; label: string; sellPreTax: number };
type Offer = {
  carrierCode: string; carrierName: string; serviceName: string; mode: "B2C" | "B2B"; etaDays: number | null; chargeableWeightGrams: number;
  total: number; sellingSubtotal: number; gst: number; lines: Line[]; payer: { sender: number; receiver: number }; partnerCode: string | null; push?: boolean;
};
type Pin = { city: string; state: string; locality: string | null } | null;
type Result = { mode: "B2C" | "B2B"; pay: Pay; offers: Offer[]; empty: { message: string } | null; pins: { origin: Pin; dest: Pin } };
type Asked = { kg: number; boxes: number; pay: Pay; cod: number };
/** One box size as typed (owner 2026-12-12: like Create Order): how many, weight of each, L × B × H in cm. */
type BoxRow = { count: string; w: string; l: string; b: string; h: string };
const BLANK: BoxRow = { count: "1", w: "", l: "", b: "", h: "" };
const n = (v: string) => (v.trim() === "" ? NaN : Number(v));
const decimal = (v: string, max = 7) => v.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1").slice(0, max);
const kgText = (kg: number) => kg.toLocaleString("en-IN", { maximumFractionDigits: 2 });
/** The boxes as numbers; a size left blank stays blank (the server then keeps the weight typed). */
const asBoxes = (rows: BoxRow[]) => rows.map((r) => {
  const dims = [n(r.l), n(r.b), n(r.h)];
  const sized = dims.every((d) => d > 0);
  return { count: Math.floor(n(r.count)), weightKg: n(r.w), ...(sized ? { lengthCm: dims[0], breadthCm: dims[1], heightCm: dims[2] } : {}) };
});
/** A PIN as it is typed (owner 2026-12-12): city and state, wrong PIN, ODA — at once, before Check rates. */
type PinSt = { s: "idle" | "loading" | "ok" | "bad" | "down"; city?: string; state?: string; oda?: boolean | null };
/** Can a courier go from pickup to delivery? A light check (0.5 kg, prepaid) once both PINs are right. */
type RouteSt = { s: "idle" | "checking" | "ok" | "none"; n?: number; side?: "pickup" | "delivery" | "route"; msg?: string };
const PIN_RE = /^[1-9]\d{5}$/;
function usePin(pin: string): PinSt {
  const [st, setSt] = useState<PinSt>({ s: "idle" });
  useEffect(() => {
    if (pin.length < 6) { setSt({ s: "idle" }); return; }
    if (!PIN_RE.test(pin)) { setSt({ s: "bad" }); return; }
    let live = true;
    setSt({ s: "loading" });
    fetch(`/api/public/pincode/${pin}/?flags=1`).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (!live) return;
      if (r.status === 404 || r.status === 422) setSt({ s: "bad" });
      else if (r.ok && j.city) setSt({ s: "ok", city: j.city, state: j.state, oda: j.oda ?? null });
      else setSt({ s: "down" });
    }).catch(() => { if (live) setSt({ s: "down" }); });
    return () => { live = false; };
  }, [pin]);
  return st;
}

/** Actual, volumetric (L×B×H ÷ 5000) and chargeable kg of all boxes, as on Create Order. */
function boxKg(rows: BoxRow[]) {
  const bx = asBoxes(rows).filter((b) => b.count > 0 && b.weightKg > 0);
  const pk = bx.map((b) => ({ count: b.count, weightKg: b.weightKg, lengthCm: b.lengthCm ?? 0, breadthCm: b.breadthCm ?? 0, heightCm: b.heightCm ?? 0 }));
  const actual = pk.reduce((t, b) => t + b.count * b.weightKg, 0);
  const vol = pk.reduce((t, b) => t + b.count * ((b.lengthCm * b.breadthCm * b.heightCm) / 5000), 0);
  return { actual, vol, kg: bx.length ? chargeableKg(pk) : 0, count: bx.reduce((t, b) => t + b.count, 0) };
}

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
export function LandingCalculator({ link, custom, plan, defaultOrigin, logos, signUpHref }: { link?: string; /** customised rate list link: that account's own prices */ custom?: string; /** "signup": the sign-up page's Gold Plus prices */ plan?: "signup"; /** pickup PIN filled in at the start */ defaultOrigin?: string; logos: Record<string, string>; signUpHref: string }) {
  const [origin, setOrigin] = useState(defaultOrigin ?? "");
  const [dest, setDest] = useState("");
  const [boxes, setBoxes] = useState<BoxRow[]>([{ ...BLANK }]);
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
  const oPin = usePin(origin), dPin = usePin(dest);
  const [route, setRoute] = useState<RouteSt>({ s: "idle" });
  // serviceability as soon as both PINs are right: the same check as the rates, for one 0.5 kg prepaid box
  useEffect(() => {
    if (oPin.s !== "ok" || dPin.s !== "ok") { setRoute({ s: "idle" }); return; }
    let live = true;
    const t = setTimeout(async () => {
      setRoute({ s: "checking" });
      try {
        const r = await fetch(`/api/franchise-rate-list/check/${plan ? `?plan=${plan}` : custom ? `?custom=${encodeURIComponent(custom)}` : link ? `?link=${encodeURIComponent(link)}` : ""}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ origin, dest, weightKg: 0.5, pay: "prepaid" }),
        });
        const j = await r.json().catch(() => ({}));
        if (!live) return;
        if (!r.ok) { setRoute({ s: "idle" }); return; }
        const n = (j.offers ?? []).length;
        setRoute(n ? { s: "ok", n } : { s: "none", side: j.empty?.kind === "pickup" ? "pickup" : j.empty?.kind === "delivery" ? "delivery" : "route", msg: j.empty?.message });
      } catch { if (live) setRoute({ s: "idle" }); }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [oPin.s, dPin.s, origin, dest, custom, link, plan]);

  useEffect(() => {
    try {
      const s = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
      if (s) {
        setOrigin(s.origin ?? ""); setDest(s.dest ?? ""); setPay(s.pay ?? "prepaid"); setCod(s.cod ?? "");
        if (Array.isArray(s.boxes) && s.boxes.length) setBoxes(s.boxes.slice(0, 20).map((b: Partial<BoxRow>) => ({ ...BLANK, ...b })));
        else if (s.weight) setBoxes([{ ...BLANK, w: String(s.weight) }]);
      }
    } catch { /* ignore */ }
  }, []);

  const sum = boxKg(boxes);
  const kg = sum.kg;
  const at = useDimFocus();
  const pi = Math.min(at.box, boxes.length - 1);
  const side = (v: string) => (n(v) > 0 ? n(v) : 0);
  const mode = kg > 0 ? modeForKg(kg) : null;
  const setBox = (i: number, k: keyof BoxRow, v: string) => setBoxes((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const fodOk = mode === "B2B";
  // FOD is B2B only: a lighter parcel falls back to Prepaid
  useEffect(() => { if (pay === "fod" && kg > 0 && !fodOk) setPay("prepaid"); }, [pay, kg, fodOk]);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    const codRs = Number(cod);
    const f: Record<string, string> = {};
    if (!PIN_RE.test(origin) || oPin.s === "bad") f.origin = "Wrong pincode — please check.";
    if (!PIN_RE.test(dest) || dPin.s === "bad") f.dest = "Wrong pincode — please check.";
    boxes.forEach((r, i) => {
      const c = n(r.count), w = n(r.w), dims = [n(r.l), n(r.b), n(r.h)];
      if (!(Number.isInteger(c) && c >= 1 && c <= 500)) f[`b${i}c`] = "1 to 500 boxes.";
      if (!(w > 0)) f[`b${i}w`] = "Enter the weight of each box.";
      else if (w > 5000) f[`b${i}w`] = "Maximum 5,000 kg.";
      const typed = dims.filter((d) => !Number.isNaN(d));
      if (typed.length && (typed.length < 3 || dims.some((d) => !(d > 0) || d > 500))) f[`b${i}d`] = "Enter length, breadth and height (1 to 500 cm), or leave all three empty.";
    });
    if (!Object.keys(f).some((k) => k.startsWith("b")) && kg > 5000) f.weightKg = "Maximum 5,000 kg in all.";
    if (pay === "cod" && !(codRs > 0)) f.codAmount = "Enter the COD amount to collect.";
    else if (pay === "cod" && codRs > 500000) f.codAmount = "Maximum ₹5,00,000.";
    setFields(f); setErr(null);
    if (Object.keys(f).length) return;
    setBusy(true); setRes(null); setShowAll(false); setOpen(null);
    try { sessionStorage.setItem(STORE, JSON.stringify({ origin, dest, boxes, pay, cod })); } catch { /* ignore */ }
    const a: Asked = { kg, boxes: sum.count, pay, cod: pay === "cod" ? codRs : 0 };
    try {
      const r = await fetch(`/api/franchise-rate-list/check/${plan ? `?plan=${plan}` : custom ? `?custom=${encodeURIComponent(custom)}` : link ? `?link=${encodeURIComponent(link)}` : ""}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin, dest, boxes: asBoxes(boxes), pay, ...(pay === "cod" ? { codAmount: codRs } : {}) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setFields(j?.error?.fields ?? {});
        setErr(j?.error?.message ?? "Something went wrong. Please try again.");
        return;
      }
      setRes(j as Result); setAsked({ ...a, kg: typeof j.chargeableKg === "number" ? j.chargeableKg : a.kg });
      const best = [...(j as Result).offers].sort(byCustomerPrice)[0]; // the cheapest
      window.dispatchEvent(new CustomEvent<RateCheck>(RATE_CHECK_EVENT, { detail: { origin, dest, weightKg: kg, pay, codAmount: a.cod, cheapest: best ? `${rupees(best.total)} (${best.carrierName})` : null } }));
      requestAnimationFrame(() => out.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch {
      setErr("Network problem. Please check your connection and try again.");
    } finally { setBusy(false); }
  }

  const list = sortForDisplay(res?.offers ?? []); // Delhivery B2C first, then cheapest first (owner 2026-12-26)
  const shown = showAll ? list : list.slice(0, 6);
  const push = pushedOffer(list);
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
          {fields.origin && oPin.s !== "ok" ? <em>{fields.origin}</em> : <PinLine st={oPin} route={route} side="pickup" />}
        </label>
        <label className={`lc-f${fields.dest ? " bad" : ""}`}>
          <span><MapPin size={15} aria-hidden="true" /> Delivery pincode</span>
          <input inputMode="numeric" maxLength={6} placeholder="e.g. 400001" value={dest}
            onChange={(e) => setDest(e.target.value.replace(/\D/g, "").slice(0, 6))} aria-invalid={!!fields.dest} />
          {fields.dest && dPin.s !== "ok" ? <em>{fields.dest}</em> : <PinLine st={dPin} route={route} side="delivery" />}
        </label>
        <div className={`lc-boxes${fields.weightKg ? " bad" : ""}`} role="group" aria-labelledby="lc-boxes-h" {...at.bind}>
          <span className="lc-pay-h" id="lc-boxes-h"><Boxes size={15} aria-hidden="true" /> Boxes — quantity, weight and size</span>
          <ParcelPicture cm={{ l: side(boxes[pi].l), b: side(boxes[pi].b), h: side(boxes[pi].h) }} active={at.dim} title={boxes.length > 1 ? `Box ${pi + 1}: how to measure` : undefined} />
          {boxes.map((r, i) => (
            <div className="lc-box" key={i}>
              <label className={`lc-f q${fields[`b${i}c`] ? " bad" : ""}`}><span>Qty</span>
                <input inputMode="numeric" value={r.count} aria-label={`Box ${i + 1}: number of boxes`} aria-invalid={!!fields[`b${i}c`]}
                  onChange={(e) => setBox(i, "count", e.target.value.replace(/\D/g, "").slice(0, 3))} /></label>
              <label className={`lc-f w${fields[`b${i}w`] ? " bad" : ""}`}><span>Weight each (kg)</span>
                <input data-dim={`${i}:`} inputMode="decimal" placeholder="e.g. 0.5" value={r.w} aria-label={`Box ${i + 1}: weight of each box in kg`} aria-invalid={!!fields[`b${i}w`]}
                  onChange={(e) => setBox(i, "w", decimal(e.target.value))} /></label>
              {(["l", "b", "h"] as const).map((k) => (
                <label key={k} className={`lc-f d${fields[`b${i}d`] ? " bad" : ""}`}><span>{k.toUpperCase()} (cm)</span>
                  <input data-dim={`${i}:${k}`} inputMode="decimal" placeholder={k === "l" ? "e.g. 20" : k === "b" ? "15" : "10"} value={r[k]} aria-label={`Box ${i + 1}: ${k === "l" ? "length" : k === "b" ? "breadth" : "height"} in cm`} aria-invalid={!!fields[`b${i}d`]}
                    onChange={(e) => setBox(i, k, decimal(e.target.value, 5))} /></label>
              ))}
              {boxes.length > 1 && <button type="button" className="lc-box-x" aria-label={`Remove box ${i + 1}`} onClick={() => setBoxes((rows) => rows.filter((_, j) => j !== i))}><Trash2 size={16} aria-hidden="true" /></button>}
              {(fields[`b${i}c`] || fields[`b${i}w`] || fields[`b${i}d`]) && <em className="lc-box-err">{fields[`b${i}c`] ?? fields[`b${i}w`] ?? fields[`b${i}d`]}</em>}
            </div>
          ))}
          {boxes.length < 20 && <button type="button" className="lc-box-add" onClick={() => setBoxes((rows) => [...rows, { ...BLANK }])}><Plus size={15} aria-hidden="true" /> Add another box size</button>}
          <ParcelWeights actual={sum.actual} vol={boxes.reduce((t, r) => t + side(r.count) * side(r.l) * side(r.b) * side(r.h) / 5000, 0)} count={sum.count} />
          {fields.weightKg ? <em>{fields.weightKg}</em> : kg > 0 && (
            <small className="lc-box-sum">
              {sum.count} box{sum.count > 1 ? "es" : ""}
              {mode && <span className={`lc-mode ${mode}`}>{mode === "B2B" ? `B2B cargo rates (above ${B2B_ABOVE_KG} kg)` : sum.count > 1 ? "B2C + B2B cargo rates (several boxes)" : `B2C parcel rates (up to ${B2B_ABOVE_KG} kg)`}</span>}
            </small>
          )}
        </div>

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
              <span className={`lc-mode ${res.mode}`}>{res.mode} · {asked.boxes > 1 ? `${asked.boxes} boxes · ` : ""}{kgText(asked.kg)} kg · {PAY_LABEL[asked.pay]}{asked.pay === "cod" ? ` ${rupees(asked.cod * 100)}` : ""}</span>
            </div>
            {!list.length && <p className="lc-empty">{res.empty?.message ?? "No courier service is available for this route."} <button type="button" className="lc-link" onClick={() => window.dispatchEvent(new Event(OPEN_CHAT_EVENT))}>Ask our team on WhatsApp</button></p>}
            <ul className="lc-list">
              {shown.map((o, i) => {
                const logo = logos[o.carrierCode];
                const fod = o.payer.receiver > 0;
                const isOpen = open === i;
                return (
                  <li key={`${o.carrierCode}-${o.serviceName}-${i}`} className={`lc-row${i === 0 ? " best" : ""}${push === o ? " push-on" : ""}`} style={{ ["--i" as string]: i }}>
                    {push === o && <PushBadge label={pushLabel(o, list)} />}
                    {push !== o && o.total === Math.min(...list.map((x) => x.total)) && <span className="lc-best"><Sparkles size={12} aria-hidden="true" /> Cheapest</span>}
                    <span className="lc-logo">{logo ? <img src={logo} alt="" loading="lazy" /> : <Package size={20} aria-hidden="true" />}</span>
                    <span className="lc-name"><b>{o.carrierName}</b><small>{o.serviceName}{o.mode === "B2B" && list.some((x) => x.mode === "B2C") ? " · B2B cargo" : ""}{o.etaDays ? <> · <Clock size={11} aria-hidden="true" /> {o.etaDays} day{o.etaDays > 1 ? "s" : ""}</> : null}</small>{o.partnerCode && <span className="lc-code" title="Courier partner code">{o.partnerCode}</span>}</span>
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
              {PAY_LABEL[asked.pay]} rates for {asked.boxes > 1 ? `${asked.boxes} boxes` : "one box"} at {kgText(asked.kg)} kg chargeable (actual or volumetric L×B×H ÷ 5000, whichever is higher){asked.pay === "cod" ? `, collecting ${rupees(asked.cod * 100)}` : ""}, the courier’s {asked.pay === "prepaid" ? "fuel and other" : asked.pay.toUpperCase()} charges included.
              The final price follows the actual weight and size at pickup.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/** The line under a PIN: checking, wrong PIN, "ODA · City, State", and (once both PINs are right) serviceable or not. */
function PinLine({ st, route, side }: { st: PinSt; route: RouteSt; side: "pickup" | "delivery" }) {
  if (st.s === "idle") return null;
  if (st.s === "loading") return <span className="lc-pin wait" role="status">Checking pincode…</span>;
  if (st.s === "bad") return <span className="lc-pin bad" role="alert">Wrong pincode — please check.</span>;
  if (st.s === "down") return <span className="lc-pin wait">Could not look up this pincode right now — you can still check rates.</span>;
  const place = [st.city, st.state].filter(Boolean).join(", ");
  const blocked = route.s === "none" && (route.side === side || (route.side === "route" && side === "delivery"));
  return (
    <span className={`lc-pin ${blocked ? "bad" : "ok"}`} role="status">
      {st.oda && <span className="lc-oda" title="Out of delivery area: the courier may add an ODA charge">ODA</span>}
      {st.oda ? `ODA pincode · ${place}` : place}
      {blocked && <> · {side === "pickup" ? "Pickup not serviceable from this pincode" : "Not serviceable — no courier delivers to this pincode"}</>}
      {side === "delivery" && route.s === "checking" && <> · checking serviceability…</>}
      {side === "delivery" && route.s === "ok" && <> · Serviceable ({route.n} courier option{route.n === 1 ? "" : "s"})</>}
    </span>
  );
}
