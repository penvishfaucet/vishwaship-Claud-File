"use client";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, Loader2, MapPin, Package, Plus, RefreshCw, Scale, Trash2, Truck } from "lucide-react";
import { formatINR } from "@/lib/money";
import { FOD_MIN_KG, FOD_RULE_TEXT } from "@/lib/payment";
import { PlanPriceChart } from "@/components/public/PlanPriceChart";
import type { PlanInfoView, PlanKey } from "@/lib/plans";
import { orderText, sortForDisplay, pushLabel, pushedOffer } from "@/lib/push-courier";
import { PushBadge } from "@/components/PushBadge";
import { ParcelPicture, ParcelWeights, useDimFocus } from "@/components/ParcelSize";
import { LiteBreakup, useLite } from "@/components/portal/lite/Lite";
import { DIM_UNITS, type DimUnit, convertDim, toCm } from "@/lib/dims";

type Box = { count: string; w: string; l: string; b: string; h: string };
type Pay = "prepaid" | "cod" | "fod";
type Loc = { city: string; state: string; locality: string | null };
type PinState = { state: "idle" | "loading" | "ok" | "bad" | "down"; loc?: Loc; msg?: string };
type Line = { code: string; label: string; sellPreTax: number };
type Offer = {
  quoteId: string; carrierCode: string; carrierName: string; serviceName: string; mode: "B2C" | "B2B"; etaDays: number | null;
  chargeableWeightGrams: number; lines: Line[]; sellingSubtotal: number; gst: number; total: number; isDemo: boolean;
  paymentMode?: Pay; payer?: { sender: number; receiver: number }; source: { key: string; name: string }; featured?: boolean; recommended?: boolean; push?: boolean;
  /** the same service on Bronze / Silver / Gold / Platinum (owner 2026-12-03/04); the price shown is Bronze */
  plan?: PlanKey | null; plans?: Partial<Record<PlanKey, Omit<Offer, "source" | "plans">>>;
  /** Courier cost (paise) — sent by the server only in Admin view of a customer's portal (owner 2026-12-12). */
  cost?: { preTax: number; gst: number; total: number; lines: Record<string, number> };
  /** Plan comparison page (/rate-calculator/, owner 2026-12-29): the same service at Gold / Gold Plus / Smart Saver. */
  prices?: PlanPrice[];
};
type PlanPrice = { id: string; name: string; total: number; gst: number; sellingSubtotal: number; lines: Line[]; payer?: { sender: number; receiver: number } };
type Service = { key: string; name: string; mode: "B2C" | "B2B"; state: "available" | "no_service" | "failed" | "not_offered" | "inactive" | "not_connected"; note?: string; count: number };
type RatePlan = { id: string; name: string; kind: "zone" | "flat" | "allin"; sub?: string };
type Saved = { origin: string; dest: string; boxes: Box[]; pay: Pay; cod: string; value?: string; /** unit of the box sizes (older saves: cm) */ unit?: DimUnit };

export const RC_MSG = {
  pinFormat: "Enter a valid 6-digit pincode.",
  pinUnknown: "Invalid pincode. Please check and try again.",
  pinDown: "We couldn't look up this pincode right now.",
} as const;
const STORE_KEY = "vs-rate-calc-v3";
const PIN_RE = /^[1-9]\d{5}$/;
const num = (v: string) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const blank: Box = { count: "1", w: "", l: "", b: "", h: "" };
const kgText = (kg: number) => kg.toLocaleString("en-IN", { maximumFractionDigits: 2 });

/** Box sizes typed in cm, inch or feet → cm, with the same rounding as the booking screen (owner 2026-12-24). */
export const boxesInCm = (boxes: Box[], unit: DimUnit): Box[] => boxes.map((b) => ({ ...b, l: String(toCm(b.l, unit)), b: String(toCm(b.b, unit)), h: String(toCm(b.h, unit)) }));

/** Pure helper (unit-tested): actual, volumetric (L×B×H/5000) and chargeable kg across boxes. */
export function boxTotals(boxes: Box[]) {
  let actual = 0, vol = 0, count = 0;
  for (const b of boxes) {
    const n = Math.max(0, Math.floor(num(b.count)));
    count += n; actual += n * Math.max(0, num(b.w)); vol += n * (num(b.l) * num(b.b) * num(b.h)) / 5000;
  }
  return { count, actual, vol, chargeable: Math.max(actual, vol) };
}

const STATE_TEXT: Record<Service["state"], string> = {
  available: "Rates available", no_service: "Doesn't serve this route", failed: "Couldn't be reached — try again",
  not_offered: "Not offered for this payment mode", inactive: "Not switched on yet", not_connected: "Not connected yet",
};

export function RateCalcV3({ logos, signedIn = false, loginHref = "/login/", endpoint = "/api/public/rates", limit, presets, storeKey = STORE_KEY, fine, ratePlans, plansOnly = false, registerHref = "/signup/" }: {
  logos: Record<string, string>; signedIn?: boolean; loginHref?: string;
  /** Rates API: the website (default), the Franchise Rate List (margin-priced) or the Customer Portal (the account's prices). */
  endpoint?: string;
  /** Show only the cheapest N options first, with a "Show more" button (Franchise Rate List). */
  limit?: number;
  /** Customer Portal: the account's saved pickup addresses (the first one fills the pickup pincode). */
  presets?: Array<{ label: string; pincode: string }>;
  /** Where this calculator remembers the last details (each page its own). */
  storeKey?: string;
  /** Line under the results. */
  fine?: string;
  /** Owner's own account only (module "rate_plan_picker"): the price lists whose rates can be shown instead of the account's own. */
  ratePlans?: RatePlan[];
  /** Sales360 (owner 2026-12-26): only the plans, no "My account" and no booking; the first plan is chosen. */
  plansOnly?: boolean;
  /** Plan comparison page: where "Register free" goes (nothing is booked from there). */
  registerHref?: string;
}) {
  // Franchise Lite accounts see their own margin in every price; everywhere else this is off
  const lite = useLite();
  const price = (o: { total: number; payer?: { receiver: number } }) => ((o.payer?.receiver ?? 0) > 0 ? o.total : lite.price(o.total));
  const [showAll, setShowAll] = useState(false);
  /** chosen price list ("" = the account's own rates) and the one the shown results are priced at */
  const [planId, setPlanId] = useState(plansOnly ? ratePlans?.[0]?.id ?? "" : "");
  const [shownPlan, setShownPlan] = useState<RatePlan | null>(null);
  const [origin, setOrigin] = useState("");
  const [dest, setDest] = useState("");
  const [oPin, setOPin] = useState<PinState>({ state: "idle" });
  const [dPin, setDPin] = useState<PinState>({ state: "idle" });
  const [boxes, setBoxes] = useState<Box[]>([{ ...blank }]);
  // sizes are kept as typed; weights, rates and booking use cmBoxes
  const [unit, setUnit] = useState<DimUnit>("cm");
  const cmBoxes = boxesInCm(boxes, unit);
  const u = DIM_UNITS.find((x) => x.id === unit)!.short;
  const changeUnit = (to: DimUnit) => {
    setBoxes((bs) => bs.map((b) => ({ ...b, l: convertDim(b.l, unit, to), b: convertDim(b.b, unit, to), h: convertDim(b.h, unit, to) })));
    setUnit(to); setErrs((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !/^b\d+[lbh]$/.test(k))));
  };
  const [pay, setPay] = useState<Pay>("prepaid");
  const [dir, setDir] = useState<"forward" | "reverse">("forward");
  const [cod, setCod] = useState("");
  const [value, setValue] = useState("");
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<"idle" | "loading" | "done" | "error" | "stale">("idle");
  const [offers, setOffers] = useState<Offer[]>([]);
  const [planInfo, setPlanInfo] = useState<PlanInfoView | null>(null);
  /** per courier: the plan price picked (quoteId), default Bronze */
  const [pick, setPick] = useState<Record<string, string>>({});
  const [services, setServices] = useState<Service[]>([]);
  const [banner, setBanner] = useState<{ tone: "err" | "warn" | "info"; text: string; retry?: boolean } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const reqNo = useRef(0);
  // Latest typed PINs: a lookup answer is used only if its PIN is still in the field (a slower, older answer is dropped).
  const latest = useRef({ origin: "", dest: "" });
  latest.current = { origin, dest };
  const resultsRef = useRef<HTMLDivElement>(null);

  const t = boxTotals(cmBoxes);
  // the animated parcel shows the box being typed (owner 2026-12-24)
  const at = useDimFocus();
  const pi = Math.min(at.box, boxes.length - 1);
  const sides = (b: Box) => ({ l: num(b.l), b: num(b.b), h: num(b.h) });
  const fodOk = t.chargeable > FOD_MIN_KG;

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storeKey) ?? localStorage.getItem(storeKey);
      if (raw) { const s = JSON.parse(raw) as Saved; setOrigin(s.origin ?? ""); setDest(s.dest ?? ""); if (s.boxes?.length) { setBoxes(s.boxes); setUnit(DIM_UNITS.some((x) => x.id === s.unit) ? s.unit! : "cm"); } setPay(s.pay ?? "prepaid"); setCod(s.cod ?? ""); setValue(s.value ?? ""); }
    } catch { /* storage unavailable */ }
    const q = new URLSearchParams(window.location.search);
    const qo = q.get("o") ?? "", qd = q.get("d") ?? "", qw = q.get("w") ?? "";
    if (PIN_RE.test(qo)) setOrigin(qo);
    if (PIN_RE.test(qd)) setDest(qd);
    if (!PIN_RE.test(qo) && presets?.length) setOrigin((o) => (PIN_RE.test(o) ? o : presets[0].pincode));
    if (/^\d{1,4}(\.\d{1,3})?$/.test(qw)) setBoxes([{ ...blank, w: qw }]);
    setRestored(true);
  }, []);
  useEffect(() => {
    if (!restored) return;
    try { sessionStorage.setItem(storeKey, JSON.stringify({ origin, dest, boxes, unit, pay, cod, value } satisfies Saved)); } catch { /* ignore */ }
  }, [restored, origin, dest, boxes, unit, pay, cod, value]);

  // FOD needs a parcel over 15 kg: move back to Prepaid when the weight drops.
  useEffect(() => { if (!fodOk && pay === "fod") setPay("prepaid"); }, [fodOk, pay]);

  // Any change after a result marks it out of date (results stay hidden until rechecked).
  // the size counts in cm: changing only the unit keeps the rates
  const sig = JSON.stringify({ origin, dest, boxes: cmBoxes, pay, cod, value, dir, planId });
  const lastSig = useRef<string | null>(null);
  useEffect(() => {
    if (lastSig.current && lastSig.current !== sig && (phase === "done" || phase === "error")) { setPhase("stale"); setBanner(null); }
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another plan chosen while rates are shown (or on their way): the same shipment is priced again at once.
  useEffect(() => { if (phase === "done" || phase === "loading") void submit(); }, [planId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Location lookup for a complete PIN; a newer edit always wins over a slower earlier answer.
  function lookup(which: "origin" | "dest", pin: string) {
    const set = which === "origin" ? setOPin : setDPin;
    if (!pin) { set({ state: "idle" }); return; }
    if (pin.length < 6) { set({ state: "idle" }); return; }
    if (!PIN_RE.test(pin)) { set({ state: "bad", msg: RC_MSG.pinFormat }); return; }
    set({ state: "loading" });
    fetch(`/api/public/pincode/${pin}/`).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (pin !== latest.current[which]) return;
      if (r.ok) set({ state: "ok", loc: { city: j.city, state: j.state, locality: j.locality ?? null } });
      else if (r.status === 404) set({ state: "bad", msg: RC_MSG.pinUnknown });
      else set({ state: "down", msg: RC_MSG.pinDown });
    }).catch(() => { if (pin === latest.current[which]) set({ state: "down", msg: RC_MSG.pinDown }); });
  }
  useEffect(() => { lookup("origin", origin); setErrs((e) => ({ ...e, origin: "" })); }, [origin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { lookup("dest", dest); setErrs((e) => ({ ...e, dest: "" })); }, [dest]); // eslint-disable-line react-hooks/exhaustive-deps

  const setBox = (i: number, k: keyof Box, v: string) => { setBoxes((bs) => bs.map((b, j) => (j === i ? { ...b, [k]: v } : b))); setErrs((e) => ({ ...e, [`b${i}${k}`]: "" })); };

  function validate() {
    const e: Record<string, string> = {};
    if (!PIN_RE.test(origin)) e.origin = RC_MSG.pinFormat; else if (oPin.state === "bad") e.origin = oPin.msg ?? RC_MSG.pinUnknown;
    if (!PIN_RE.test(dest)) e.dest = RC_MSG.pinFormat; else if (dPin.state === "bad") e.dest = dPin.msg ?? RC_MSG.pinUnknown;
    boxes.forEach((b, i) => {
      if (!(Math.floor(num(b.count)) >= 1)) e[`b${i}count`] = "Enter at least 1 box.";
      if (!(num(b.w) > 0)) e[`b${i}w`] = "Enter the weight in kg.";
      else if (num(b.w) > 5000) e[`b${i}w`] = "Maximum 5000 kg per box.";
      for (const k of ["l", "b", "h"] as const) {
        const cm = num(cmBoxes[i][k]);
        if (!(cm > 0)) e[`b${i}${k}`] = `Enter in ${u}.`;
        else if (cm > 500) e[`b${i}${k}`] = "Maximum 500 cm.";
      }
    });
    if (!(num(value) > 0)) e.value = "Enter the invoice value.";
    if (pay === "cod" && !(num(cod) > 0)) e.cod = "Enter the COD amount to collect.";
    setErrs(e);
    return e;
  }

  async function submit(ev?: React.FormEvent) {
    ev?.preventDefault();
    const e = validate();
    const firstBad = Object.keys(e)[0];
    if (firstBad) {
      setBanner({ tone: "err", text: "Please fix the highlighted fields." });
      const id = firstBad === "origin" ? "rc-o" : firstBad === "dest" ? "rc-d" : firstBad === "cod" ? "rc-cod" : firstBad === "value" ? "rc-val" : `rc-${firstBad.slice(2)}${firstBad[1]}`;
      document.getElementById(id)?.focus();
      return;
    }
    const my = ++reqNo.current;
    setPhase("loading"); setBanner(null); setOpen(null);
    lastSig.current = sig;
    try {
      const r = await fetch(endpoint, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          originPincode: origin, destinationPincode: dest, direction: dir, paymentType: dir === "reverse" ? "prepaid" : pay, codAmountRupees: dir !== "reverse" && pay === "cod" ? num(cod) : 0, declaredValueRupees: num(value),
          packages: cmBoxes.map((b) => ({ count: Math.floor(num(b.count)), lengthCm: num(b.l), breadthCm: num(b.b), heightCm: num(b.h), weightKg: num(b.w) })),
          ...(planId ? { ratePlanId: planId } : {}),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (my !== reqNo.current) return;
      if (!r.ok) {
        const f = (j?.error?.fields ?? {}) as Record<string, string>;
        if (Object.keys(f).length) {
          setErrs(f);
          if (f.origin === RC_MSG.pinUnknown) setOPin({ state: "bad", msg: RC_MSG.pinUnknown });
          if (f.dest === RC_MSG.pinUnknown) setDPin({ state: "bad", msg: RC_MSG.pinUnknown });
        }
        setPhase("error");
        setBanner({ tone: "err", text: j?.error?.message ?? "We couldn't fetch rates right now. Your details are kept — please try again.", retry: r.status >= 500 || r.status === 429 });
        return;
      }
      setOffers(j.offers ?? []); setShownPlan(j.ratePlan ?? null); setPlanInfo(j.plans ?? null); setPick({}); setServices(j.services ?? []); setShowAll(false); setPhase("done");
      if (!(j.offers ?? []).length) {
        const kind = j.empty?.kind as string | undefined;
        if (kind === "pickup") setErrs((x) => ({ ...x, origin: j.empty.message }));
        if (kind === "delivery") setErrs((x) => ({ ...x, dest: j.empty.message }));
        setBanner({ tone: kind === "retry" ? "warn" : "info", text: j.empty?.message ?? "No courier service is available for this pickup and delivery route.", retry: kind === "retry" });
      }
      requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }));
    } catch {
      if (my !== reqNo.current) return;
      setPhase("error");
      setBanner({ tone: "err", text: "We couldn't reach the server. Your details are kept — please try again.", retry: true });
    }
  }

  /** the plan whose breakdown is shown on the comparison page (the first one until another is tapped) */
  const planOf = (o: Offer) => o.prices?.find((p) => p.id === pick[o.quoteId]) ?? o.prices?.[0];
  const picked = (o: Offer) => (o.plans && Object.values(o.plans).find((v) => v && v.quoteId === pick[o.quoteId])) || o;
  function continueToBook(o: Offer) {
    try { localStorage.setItem(storeKey, JSON.stringify({ origin, dest, boxes, unit, pay, cod, value } satisfies Saved)); } catch { /* ignore */ }
    const pk = cmBoxes.map((b) => [Math.floor(num(b.count)), num(b.l), num(b.b), num(b.h), num(b.w)].join("*")).join("~");
    const q = new URLSearchParams({ dest, weight: String(t.actual), mode: o.mode, pay, pk, ...(pay === "cod" ? { cod } : {}), qc: o.carrierCode, qs: o.serviceName, qt: String(price(picked(o))), ...(picked(o).plan ? { qp: picked(o).plan! } : {}) });
    const next = `/portal/orders/new/?${q.toString()}`;
    window.location.href = signedIn ? next : `${loginHref}${loginHref.includes("?") ? "&" : "?"}next=${encodeURIComponent(next)}`;
  }

  const err = (k: string) => (errs[k] ? <span className="rc-err" id={`e-${k}`}><AlertTriangle size={14} aria-hidden="true" />{errs[k]}</span> : null);
  const inv = (k: string, extra?: string) => {
    const ids = [errs[k] ? `e-${k}` : "", extra ?? ""].filter(Boolean).join(" ");
    return { "aria-invalid": errs[k] ? true : undefined, "aria-describedby": ids || undefined };
  };

  function PinField({ id, label, which, value, set, st, ph }: { id: string; label: string; which: "origin" | "dest"; value: string; set: (v: string) => void; st: PinState; ph: string }) {
    return (
      <div className="rc-fld">
        <label htmlFor={id}>{label}</label>
        <div className={`rc-pin${errs[which] ? " bad" : st.state === "ok" ? " good" : ""}`}>
          <MapPin size={18} aria-hidden="true" />
          <input id={id} inputMode="numeric" autoComplete="off" maxLength={6} placeholder={ph} value={value} onChange={(e) => set(e.target.value.replace(/\D/g, "").slice(0, 6))} {...inv(which, `${id}-loc`)} />
          {st.state === "loading" && <Loader2 className="rc-spin" size={18} aria-label="Looking up pincode" />}
          {st.state === "ok" && <CheckCircle2 size={18} className="ok" aria-hidden="true" />}
        </div>
        <div id={`${id}-loc`} aria-live="polite" className="rc-loc">
          {errs[which] ? err(which)
            : st.state === "ok" && st.loc ? <span className="place"><b>{[st.loc.city, st.loc.state].filter(Boolean).join(", ")}</b>{st.loc.locality && <span>{st.loc.locality}</span>}</span>
              : st.state === "loading" ? <span className="hint">Finding location…</span>
                : st.state === "bad" ? <span className="rc-err"><AlertTriangle size={14} aria-hidden="true" />{st.msg}</span>
                  : st.state === "down" ? <span className="hint">{st.msg} <button type="button" className="rc-link" onClick={() => lookup(which, value)}>Retry</button></span>
                    : <span className="hint">City and state appear after 6 digits</span>}
        </div>
      </div>
    );
  }

  // one list across B2C and B2B (owner rule 2026-11-23): Delhivery B2C first, then the cheapest to the dearest (owner 2026-12-26)
  const groups = [{ mode: "ALL" as const, list: sortForDisplay(offers) }];
  const push = pushedOffer(offers); // our Delhivery B2C: green card (owner 2026-12-26)
  const unavailable = services.filter((s) => s.state !== "available");

  return (
    <div className="rc">
      <form className="rc-form" onSubmit={submit} noValidate>
        {ratePlans && ratePlans.length > 0 && (
          <section className="rc-panel" aria-labelledby="rc-plan-h">
            <h2 id="rc-plan-h" className="rc-ph">Rates of which plan?</h2>
            <div className="rc-pay" role="radiogroup" aria-labelledby="rc-plan-h" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))" }}>
              {[...(plansOnly ? [] : [{ id: "", name: "My account", kind: null, sub: undefined }]), ...ratePlans].map((p) => (
                <button key={p.id || "own"} type="button" role="radio" aria-checked={planId === p.id} className={planId === p.id ? "on" : ""} onClick={() => setPlanId(p.id)}>
                  <b>{p.name}</b><span>{p.kind === null ? "The rates you book at" : p.kind === "allin" ? p.sub ?? "One all-India rate, COD + RTO included" : p.kind === "flat" ? "Flat rate plan" : "Zone-wise plan"}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="rc-panel" aria-labelledby="rc-route-h">
          <h2 id="rc-route-h" className="rc-ph"><span className="n">1</span>Route</h2>
          <div className="rc-pay" role="radiogroup" aria-label="Direction" style={{ marginBottom: 14 }}>
            <button type="button" role="radio" aria-checked={dir === "forward"} className={dir === "forward" ? "on" : ""} onClick={() => setDir("forward")}><b>Forward</b><span>Seller → buyer delivery</span></button>
            <button type="button" role="radio" aria-checked={dir === "reverse"} className={dir === "reverse" ? "on" : ""} onClick={() => { setDir("reverse"); setPay("prepaid"); }}><b>Reverse</b><span>Return pickup from the buyer</span></button>
          </div>
          {presets && presets.length > 0 && (
            <div className="rc-fld" style={{ marginBottom: 12 }}>
              <label htmlFor="rc-preset">Saved pickup address</label>
              <div className="rc-unit"><select id="rc-preset" value={presets.some((p) => p.pincode === origin) ? origin : ""} onChange={(e) => e.target.value && setOrigin(e.target.value)}>
                <option value="">Type a pincode below</option>
                {presets.map((p) => <option key={p.pincode + p.label} value={p.pincode}>{p.label}</option>)}
              </select></div>
            </div>
          )}
          <div className="rc-grid2">
            {PinField({ id: "rc-o", label: dir === "reverse" ? "Pickup Pincode (buyer)" : "Pickup Pincode", which: "origin", value: origin, set: setOrigin, st: oPin, ph: "e.g. 249402" })}
            {PinField({ id: "rc-d", label: dir === "reverse" ? "Return to Pincode (your warehouse)" : "Delivery Pincode", which: "dest", value: dest, set: setDest, st: dPin, ph: "e.g. 400001" })}
          </div>
        </section>

        <section className="rc-panel" aria-labelledby="rc-box-h">
          <h2 id="rc-box-h" className="rc-ph"><span className="n">2</span>Boxes</h2>
          <div className="rc-units" role="radiogroup" aria-label="Box size unit">
            <span>Box size in</span>
            {DIM_UNITS.map((x) => <button key={x.id} type="button" role="radio" aria-checked={unit === x.id} className={unit === x.id ? "on" : ""} onClick={() => unit !== x.id && changeUnit(x.id)}>{x.label}</button>)}
          </div>
          <ParcelPicture cm={sides(cmBoxes[pi])} typed={sides(boxes[pi])} unit={u} active={at.dim} title={boxes.length > 1 ? `Box type ${pi + 1}: how to measure` : undefined} />
          <div className="rc-boxes" {...at.bind}>
            {boxes.map((b, i) => (
              <fieldset key={i} className="rc-box">
                <legend><Package size={16} aria-hidden="true" />{boxes.length > 1 ? `Box type ${i + 1}` : "Box details"}</legend>
                {boxes.length > 1 && <button type="button" className="rc-rm" onClick={() => setBoxes((bs) => bs.filter((_, j) => j !== i))} aria-label={`Remove box type ${i + 1}`}><Trash2 size={16} aria-hidden="true" />Remove</button>}
                <div className="rc-dims">
                  {(["l", "b", "h"] as const).map((k) => (
                    <div key={k} className="rc-fld">
                      <label htmlFor={`rc-${k}${i}`}>{k === "l" ? "Length (L)" : k === "b" ? "Breadth (B)" : "Height (H)"}</label>
                      <div className="rc-unit"><input id={`rc-${k}${i}`} data-dim={`${i}:${k}`} inputMode="decimal" placeholder="0" value={b[k]} onChange={(e) => setBox(i, k, e.target.value.replace(/[^\d.]/g, "").slice(0, 6))} {...inv(`b${i}${k}`)} /><span>{u}</span></div>
                      {err(`b${i}${k}`)}
                    </div>
                  ))}
                </div>
                {unit !== "cm" && (["l", "b", "h"] as const).every((k) => num(cmBoxes[i][k]) > 0) && <p className="rc-cm" aria-live="polite">= {cmBoxes[i].l} × {cmBoxes[i].b} × {cmBoxes[i].h} cm (used for the rates and booking)</p>}
                <div className="rc-grid2 tight">
                  <div className="rc-fld">
                    <label htmlFor={`rc-w${i}`}>Weight per box</label>
                    <div className="rc-unit"><input id={`rc-w${i}`} data-dim={`${i}:`} inputMode="decimal" placeholder="0.5" value={b.w} onChange={(e) => setBox(i, "w", e.target.value.replace(/[^\d.]/g, "").slice(0, 8))} {...inv(`b${i}w`)} /><span>kg</span></div>
                    {err(`b${i}w`)}
                  </div>
                  <div className="rc-fld">
                    <label htmlFor={`rc-count${i}`}>Number of boxes</label>
                    <div className="rc-unit"><input id={`rc-count${i}`} inputMode="numeric" value={b.count} onChange={(e) => setBox(i, "count", e.target.value.replace(/\D/g, "").slice(0, 3))} {...inv(`b${i}count`)} /><span>box</span></div>
                    {err(`b${i}count`)}
                  </div>
                </div>
              </fieldset>
            ))}
          </div>
          {boxes.length < 10 && <button type="button" className="rc-add" onClick={() => setBoxes((bs) => [...bs, { ...blank }])}><Plus size={18} aria-hidden="true" />Add another box size</button>}
          <ParcelWeights actual={t.actual} vol={t.vol} count={t.count} />
        </section>

        <section className="rc-panel" aria-labelledby="rc-pay-h">
          <h2 id="rc-pay-h" className="rc-ph"><span className="n">3</span>Payment</h2>
          {dir === "reverse" ? <p className="rc-loc"><span className="hint">Reverse pickup is prepaid — you pay the return freight.</span></p> : (
          <div className="rc-pay" role="radiogroup" aria-labelledby="rc-pay-h">
            {([["prepaid", "Prepaid", "You pay the freight"], ["cod", "Cash on Delivery", "Courier collects the goods amount"], ["fod", "FOD", fodOk ? "Receiver pays the freight (B2B)" : FOD_RULE_TEXT]] as const).map(([k, l, d]) => {
              const dis = k === "fod" && !fodOk;
              return (
                <button key={k} type="button" role="radio" aria-checked={pay === k} aria-disabled={dis || undefined} disabled={dis} className={pay === k ? "on" : ""} onClick={() => setPay(k)}>
                  <b>{l}</b><span>{d}</span>
                </button>
              );
            })}
          </div>
          )}
          <div className="rc-grid2" style={{ marginTop: 14 }}>
            <div className="rc-fld">
              <label htmlFor="rc-val">Invoice value</label>
              <div className="rc-unit pre"><span>₹</span><input id="rc-val" inputMode="decimal" placeholder="Goods value" value={value} onChange={(e) => { setValue(e.target.value.replace(/[^\d.]/g, "").slice(0, 9)); setErrs((x) => ({ ...x, value: "" })); }} {...inv("value")} /></div>
              {err("value")}
            </div>
          {dir !== "reverse" && pay === "cod" && (
            <div className="rc-fld">
              <label htmlFor="rc-cod">COD amount to collect</label>
              <div className="rc-unit pre"><span>₹</span><input id="rc-cod" inputMode="decimal" placeholder="0" value={cod} onChange={(e) => { setCod(e.target.value.replace(/[^\d.]/g, "").slice(0, 9)); setErrs((x) => ({ ...x, cod: "" })); }} {...inv("cod")} /></div>
              {err("cod")}
            </div>
          )}
          </div>
        </section>

        <div className="rc-submit">
          <button className="w-btn pri rc-go" disabled={phase === "loading"}>
            {phase === "loading" ? <><Loader2 className="rc-spin" size={20} aria-hidden="true" />Checking couriers…</> : phase === "stale" ? "Check Updated Rates" : "Check Rates"}
          </button>
          <p>B2C or B2B rates by the weight of your shipment, the same as at booking. Prices include GST.</p>
        </div>
      </form>

      <div ref={resultsRef} className="rc-results" aria-live="polite" aria-busy={phase === "loading"} tabIndex={-1}>
        {banner && (
          <div className={`rc-banner ${banner.tone}`} role={banner.tone === "err" ? "alert" : "status"}>
            <AlertTriangle size={18} aria-hidden="true" /><span>{banner.text}</span>
            {banner.retry && <button type="button" className="w-btn ghost sm" onClick={() => submit()}><RefreshCw size={16} aria-hidden="true" />Retry</button>}
          </div>
        )}
        {phase === "stale" && <div className="rc-banner info" role="status"><RefreshCw size={18} aria-hidden="true" /><span>Your shipment details changed. Select <b>Check Updated Rates</b> to see current prices.</span></div>}
        {phase === "loading" && <div className="rc-skels" aria-label="Loading rates"><div /><div /><div /></div>}
        {phase === "idle" && !banner && (
          <div className="rc-empty"><Truck size={34} aria-hidden="true" /><h3>Your rates will appear here</h3><p>Enter both pincodes and your box details, then select <b>Check Rates</b>.</p></div>
        )}

        {phase === "done" && offers.length > 0 && groups.map(({ mode, list }) => list.length > 0 && (
          <section key={mode} className="rc-group" aria-labelledby={`rc-g-${mode}`}>
            <header>
              <h3 id={`rc-g-${mode}`}>{shownPlan ? `${shownPlan.name} rates (${shownPlan.kind === "allin" ? (shownPlan.sub ?? "one all-India rate, COD + RTO included").replace(/^One/, "one") : shownPlan.kind === "flat" ? "Flat" : "zone-wise"})` : "All courier services"}</h3>
              <span>{list.length} option{list.length > 1 ? "s" : ""} · {orderText(list)}</span>
            </header>
            {planInfo && list.some((o) => o.plans) && <p className="rc-plans-note">Each courier at <b>Bronze</b>, <b>Silver</b>, <b>Gold</b> and <b>Platinum</b> — tap a plan, then <b>Continue to Book</b>. Bronze: no condition. Silver: first {planInfo.silver.trialShipments} shipments on any recharge (min ₹500), then recharges of ₹{(planInfo.silver.minRechargePaise / 100).toLocaleString("en-IN")}+. Gold: first {planInfo.gold.trialShipments}, then ₹{(planInfo.gold.minRechargePaise / 100).toLocaleString("en-IN")}+. Platinum: first {planInfo.platinum.trialShipments}, then ₹{(planInfo.platinum.minRechargePaise / 100).toLocaleString("en-IN")}+.</p>}
            <div className="rc-list">
              {(limit && !showAll ? list.slice(0, limit) : list).map((o, i) => {
                const lowest = list.reduce((m, x) => (x.total < m.total ? x : m), list[0]).quoteId === o.quoteId;
                const logo = logos[o.carrierCode];
                const isOpen = open === o.quoteId;
                const fod = (o.payer?.receiver ?? 0) > 0;
                const shown = planOf(o) ?? o;
                return (
                  <article key={o.quoteId} className={`rc-offer${i === 0 ? " best" : ""}${push === o ? " push-on" : ""}`}>
                    {push === o && <PushBadge label={pushLabel(o, offers)} />}
                    <div className="who">
                      <span className="lg">{logo ? <img src={logo} alt="" /> : <span className="ini">{o.carrierName.slice(0, 2).toUpperCase()}</span>}</span>
                      <span className="nm"><b>{o.carrierName} <span className={`rc-mode ${o.mode.toLowerCase()}`}>{o.mode}</span></b><span>{o.serviceName}</span>{!lite.on && <span className="src">Code: {o.source.name}</span>}</span>
                    </div>
                    <ul className="facts">
                      <li><Scale size={15} aria-hidden="true" />{kgText(o.chargeableWeightGrams / 1000)} kg chargeable</li>
                      <li><Clock size={15} aria-hidden="true" />{o.etaDays ? `Est. ${o.etaDays} day${o.etaDays > 1 ? "s" : ""}` : "Transit time on booking"}</li>
                      {!push && (list.some((x) => x.recommended) ? o.recommended : o.featured && list.find((x) => x.featured) === o) && <li className="best">Recommended</li>}
                      {lowest && <li className="best">Lowest price</li>}
                      {o.isDemo && <li>Sample rate</li>}
                    </ul>
                    {!o.prices && <div className="price">
                      <b>{formatINR(price(picked(o)))}</b>
                      <span>{fod ? `You pay ${formatINR(picked(o).payer!.sender)} · receiver ${formatINR(picked(o).payer!.receiver)}` : `incl. GST${o.plans && picked(o).plan ? ` · ${planInfo?.[picked(o).plan!].label ?? ""}` : ""}`}</span>
                    </div>}
                    {o.prices && (
                      <div className="rc-3" role="radiogroup" aria-label={`${o.carrierName} ${o.serviceName}: price on each plan`}>
                        {o.prices.map((p) => (
                          <button key={p.id} type="button" role="radio" aria-checked={shown === p} className={shown === p ? "on" : ""} onClick={() => setPick((x) => ({ ...x, [o.quoteId]: p.id }))}>
                            <span>{p.name}</span><b>{formatINR(p.total)}</b><small>{fod && p.payer ? `receiver pays ${formatINR(p.payer.receiver)}` : "incl. GST"}</small>
                          </button>
                        ))}
                      </div>
                    )}
                    {o.cost && (
                      <div className="rc-admin-cost" style={{ ...(o.plans ? { gridColumn: "1 / -1" } : { gridArea: "plans" }), display: "flex", flexWrap: "wrap", gap: "4px 14px", alignItems: "center", padding: "7px 10px", borderRadius: 8, background: "#fff7ed", border: "1px dashed #f59e0b", fontSize: 13 }}>
                        <span style={{ fontWeight: 700, color: "var(--m-9a3412,#9a3412)", fontSize: "var(--t-s,11px)", letterSpacing: ".04em", textTransform: "uppercase" }}>Admin view only</span>
                        <span title="The courier partner's own rate calculator shows the rate before GST; the partner debits it + 18% GST from our wallet.">Partner rate <b>{formatINR(o.cost.preTax)}</b> (as on the partner's panel, before GST) · we pay <b>{formatINR(o.cost.total)}</b> incl. GST</span>
                        <span>Customer pays <b>{formatINR(o.total)}</b></span>
                        <span style={{ color: o.total - o.cost.total >= 0 ? "#166534" : "#b91c1c" }}>Margin <b>{formatINR(o.total - o.cost.total)}</b>{o.cost.total > 0 ? ` (${(((o.total - o.cost.total) / o.cost.total) * 100).toFixed(1)}%)` : ""}</span>
                      </div>
                    )}
                    {o.plans && !lite.on && <div className="plans"><PlanPriceChart plans={o.plans} info={planInfo} name={`${o.carrierName} ${o.serviceName}`} selected={picked(o).quoteId} onSelect={(id) => setPick((p) => ({ ...p, [o.quoteId]: id }))} /></div>}
                    <div className="acts">
                      {!lite.on && <button type="button" className="rc-link" aria-expanded={isOpen} aria-controls={`brk-${o.quoteId}`} onClick={() => setOpen(isOpen ? null : o.quoteId)}>
                        {isOpen ? "Hide" : "View"} breakdown{o.prices ? ` (${planOf(o)!.name})` : ""} <ChevronDown size={16} aria-hidden="true" style={{ transform: isOpen ? "rotate(180deg)" : undefined }} />
                      </button>}
                      {/* another plan's price cannot be booked from this account: booking uses the account's own rates */}
                      {o.prices ? <a className="w-btn navy sm" href={registerHref}>Register free</a> : !shownPlan && <button type="button" className="w-btn navy sm" onClick={() => continueToBook(o)}>Continue to Book</button>}
                    </div>
                    {lite.on && <div style={{ gridColumn: "1 / -1" }}><LiteBreakup payable={picked(o).total} fod={fod} lines={picked(o).lines} gst={picked(o).gst} /></div>}
                    {isOpen && !lite.on && (
                      <dl className="brk" id={`brk-${o.quoteId}`}>
                        {shown.lines.map((l) => <div key={l.code}><dt>{l.label}</dt><dd>{formatINR(l.sellPreTax)}{o.cost && o.cost.lines[l.code] != null && <small style={{ color: "var(--m-9a3412,#9a3412)", marginLeft: 6 }}>(cost {formatINR(o.cost.lines[l.code])})</small>}</dd></div>)}
                        <div><dt>Subtotal</dt><dd>{formatINR(shown.sellingSubtotal)}</dd></div>
                        <div><dt>GST</dt><dd>{formatINR(shown.gst)}</dd></div>
                        <div className="t"><dt>Total payable</dt><dd>{formatINR(shown.total)}</dd></div>
                        {o.cost && <div style={{ color: "var(--m-9a3412,#9a3412)" }}><dt>Courier cost incl. GST (Admin view)</dt><dd>{formatINR(o.cost.total)}</dd></div>}
                      </dl>
                    )}
                  </article>
                );
              })}
            </div>
            {limit && !showAll && list.length > limit && (
              <button type="button" className="w-btn out rc-more" onClick={() => setShowAll(true)} aria-expanded={false}>
                Show more courier partner rates ({list.length - limit} more) <ChevronDown size={18} aria-hidden="true" />
              </button>
            )}
          </section>
        ))}

        {phase === "done" && unavailable.length > 0 && (!limit || showAll) && (
          <section className="rc-unavail" aria-labelledby="rc-un-h">
            <h3 id="rc-un-h">{offers.length ? "Services without a rate for this shipment" : "Service status"}</h3>
            <ul>
              {services.map((s) => (
                <li key={s.key} className={`s-${s.state}`}>
                  <span className={`rc-mode ${s.mode.toLowerCase()}`}>{s.mode}</span>
                  <b>{s.name}</b>
                  <span className="st">{STATE_TEXT[s.state]}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {phase === "done" && offers.length > 0 && <p className="rc-fine">{shownPlan && !plansOnly ? `${shownPlan.name} rates are shown for checking only. To book, choose "My account" — bookings use your account's own rates.` : fine ?? "Rates are rechecked when you book. Booking needs a Vishwaship account — your details are kept through login."}</p>}
      </div>
    </div>
  );
}
