"use client";
import { useEffect, useState } from "react";
import { formatINR } from "@/lib/money";
import { carrierLogo } from "@/lib/site";
import type { PlanInfoView, PlanKey } from "@/lib/plans";
import { PlanPriceChart } from "./PlanPriceChart";
import { ParcelPicture, ParcelWeights, useDimFocus } from "@/components/ParcelSize";
import { byCustomerPrice } from "@/lib/offer-order";
import { firstWithPush, pushLabel, pushedOffer } from "@/lib/push-courier";
import { PushBadge } from "@/components/PushBadge";

export interface OfferView {
  quoteId: string;
  carrierCode: string;
  carrierName: string;
  serviceName: string;
  mode: "B2C" | "B2B";
  etaDays?: number;
  chargeableWeightGrams: number;
  lines: Array<{ code: string; label: string; sellPreTax: number }>;
  sellingSubtotal: number;
  gst: number;
  total: number;
  expiresAt: string;
  /** Surcharge not confirmed by the carrier (e.g. ODA): shown, not bookable. */
  pending?: string | null;
  /** This courier refused this PIN at an earlier booking: shown with this warning (may fail again). */
  warning?: string | null;
  provider?: string;
  paymentMode?: "prepaid" | "cod" | "fod";
  /** sender = charged to the seller's wallet; receiver = collected from the receiver at delivery (FOD) */
  payer?: { sender: number; receiver: number };
  pricingSource?: string;
  isDemo: boolean;
  isPilot?: boolean;
  partnerCode?: string | null;
  /** Velocity service: listed first and marked Recommended (owner 2026-12-11). */
  featured?: boolean;
  /** The most profitable offer (owner 2026-12-11): marked Recommended. */
  recommended?: boolean;
  /** Our Delhivery B2C: green "Recommended" card (owner 2026-12-26). */
  push?: boolean;
  /** The plan this price is on (Bronze / Silver / Gold / Platinum). */
  plan?: PlanKey | null;
  /** The same service on each plan, each with its own quote to book. */
  plans?: Partial<Record<PlanKey, OfferView>>;
  /** Courier scores for the delivery PIN (out of 5) when a courier partner's rate reply states them. */
  scores?: { delivery?: number; pickup?: number; rto?: number; overall?: number } | null;
}

interface Props {
  /** "public" -> /api/public/quote (global markup); "portal" -> /api/portal/quote (org markup from session). */
  scope: "public" | "portal";
  layout?: "stacked" | "wide";
  bookHref?: (o: OfferView, input: CalcInput) => string;
  initial?: Partial<CalcInput>;
  /** Quote API override (Franchise Rate List). */
  endpoint?: string;
  /** Show only the cheapest N options first, then a "Show more" button. */
  limit?: number;
  bookLabel?: string;
  /** Show City, State under the pincodes as they are typed. */
  pinLookup?: boolean;
  hidePartnerCode?: boolean;
}

/** City, State for a 6-digit PIN (public lookup), shown under the pincode field. */
function PinPlace({ pin }: { pin: string }) {
  const [txt, setTxt] = useState("");
  useEffect(() => {
    if (!/^[1-9]\d{5}$/.test(pin)) { setTxt(""); return; }
    let live = true;
    setTxt("…");
    fetch(`/api/public/pincode/${pin}/`).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (!live) return;
      setTxt(r.ok && j.city ? `${j.city}, ${j.state}` : r.status === 404 ? "Invalid pincode" : "");
    }).catch(() => { if (live) setTxt(""); });
    return () => { live = false; };
  }, [pin]);
  return txt ? <div className={txt === "Invalid pincode" ? "tiny err" : "tiny muted"} style={{ marginTop: 4 }}>{txt}</div> : null;
}

export interface CalcInput {
  mode: "B2C" | "B2B"; origin: string; destination: string; weightKg: string;
  payment: "prepaid" | "cod" | "fod"; codAmount: string; l: string; b: string; h: string;
  /** forward = to the buyer; reverse = return pickup from the buyer back to the seller (prepaid only) */
  direction: "forward" | "reverse";
}

const DEFAULTS: CalcInput = { mode: "B2C", origin: "110034", destination: "411001", weightKg: "1.2", payment: "prepaid", codAmount: "", l: "20", b: "15", h: "10", direction: "forward" };

export function RateCalculator({ scope, layout = "stacked", bookHref, initial, endpoint, limit, bookLabel, pinLookup, hidePartnerCode }: Props) {
  const [showAll, setShowAll] = useState(false);
  const [f, setF] = useState<CalcInput>({ ...DEFAULTS, ...initial });
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [offers, setOffers] = useState<OfferView[]>([]);
  const [planInfo, setPlanInfo] = useState<PlanInfoView | null>(null);
  const [msg, setMsg] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const set = <K extends keyof CalcInput>(k: K, v: CalcInput[K]) => setF((s) => ({ ...s, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!/^[1-9]\d{5}$/.test(f.origin) || !/^[1-9]\d{5}$/.test(f.destination)) {
      setState("error"); setMsg("Enter valid 6-digit pickup and delivery pincodes."); return;
    }
    setState("loading"); setMsg("");
    try {
      const r = await fetch(endpoint ?? (scope === "public" ? "/api/public/quote" : "/api/portal/quote"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: f.mode, originPincode: f.origin, destinationPincode: f.destination, direction: f.direction,
          paymentType: f.direction === "reverse" ? "prepaid" : f.payment,
          codAmountRupees: f.direction !== "reverse" && f.payment === "cod" ? Number(f.codAmount || 0) : 0,
          packages: [{ count: 1, lengthCm: Number(f.l || 1), breadthCm: Number(f.b || 1), heightCm: Number(f.h || 1), weightKg: Number(f.weightKg) }],
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Could not fetch rates");
      setOffers([...(j.offers as OfferView[])].sort(byCustomerPrice)); // cheapest first (owner 2026-12-14)
      setPlanInfo(j.plans ?? null);
      setShowAll(false);
      setState("done");
      const why = (j.notices ?? []) as string[];
      if (!j.offers.length) setMsg(f.payment === "fod" ? "FOD (freight paid by the receiver) is not available yet for this route — it is offered on Delhivery B2B once activated. Choose Prepaid or COD." : `No courier currently services this route with these details.${why.length ? " " + why.join(" · ") : ""}`);
      else if (why.length) setMsg(`Some services gave no rate: ${why.join(" · ")}`);
    } catch (err) {
      setState("error"); setMsg((err as Error).message);
    }
  }

  const best = offers[0];
  const push = pushedOffer(offers);
  const at = useDimFocus();
  const pos = (v: string) => (Number(v) > 0 ? Number(v) : 0);
  const cm = { l: pos(f.l), b: pos(f.b), h: pos(f.h) };
  const form = (
    <form onSubmit={submit} aria-describedby="calc-status">
      <div className="seg2 mb12" role="radiogroup" aria-label="Direction">
        <button type="button" role="radio" aria-checked={f.direction === "forward"} className={f.direction === "forward" ? "on" : ""} onClick={() => set("direction", "forward")}><b>Forward</b><span>Seller → buyer delivery</span></button>
        <button type="button" role="radio" aria-checked={f.direction === "reverse"} className={f.direction === "reverse" ? "on" : ""} onClick={() => setF((s) => ({ ...s, direction: "reverse", payment: "prepaid" }))}><b>Reverse</b><span>Return pickup from buyer</span></button>
      </div>
      <div className="seg2 mb12" role="radiogroup" aria-label="Shipment type">
        <button type="button" role="radio" aria-checked={f.mode === "B2C"} className={f.mode === "B2C" ? "on" : ""} onClick={() => set("mode", "B2C")}><b>B2C</b><span>Under 15 kg parcel</span></button>
        <button type="button" role="radio" aria-checked={f.mode === "B2B"} className={f.mode === "B2B" ? "on" : ""} onClick={() => set("mode", "B2B")}><b>B2B</b><span>15 kg and above</span></button>
      </div>
      <div className="grid2" style={{ gap: 12 }}>
        <div className="field"><label htmlFor="c-o">{f.direction === "reverse" ? "Pickup pincode (buyer)" : "Pickup pincode"}</label><input id="c-o" className="input" inputMode="numeric" maxLength={6} required value={f.origin} onChange={(e) => set("origin", e.target.value.replace(/\D/g, ""))} />{pinLookup && <PinPlace pin={f.origin} />}</div>
        <div className="field"><label htmlFor="c-d">{f.direction === "reverse" ? "Return to pincode (your warehouse)" : "Delivery pincode"}</label><input id="c-d" className="input hl" inputMode="numeric" maxLength={6} required value={f.destination} onChange={(e) => set("destination", e.target.value.replace(/\D/g, ""))} />{pinLookup && <PinPlace pin={f.destination} />}</div>
        <div className="field"><label htmlFor="c-w">Weight (kg)</label><input id="c-w" className="input" type="number" step="0.01" min="0.01" required value={f.weightKg} onChange={(e) => set("weightKg", e.target.value)} /></div>
        <div className="field"><label htmlFor="c-p">Payment</label>
          {f.direction === "reverse"
            ? <select id="c-p" className="select" value="prepaid" disabled><option value="prepaid">Prepaid (reverse pickup)</option></select>
            : <select id="c-p" className="select" value={f.payment} onChange={(e) => set("payment", e.target.value as "prepaid" | "cod" | "fod")}><option value="prepaid">Prepaid</option><option value="cod">COD</option><option value="fod">FOD — freight paid by receiver</option></select>}
        </div>
        {f.direction !== "reverse" && f.payment === "cod" && (
          <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="c-cod">COD amount to collect (₹)</label><input id="c-cod" className="input" type="number" min="1" required value={f.codAmount} onChange={(e) => set("codAmount", e.target.value)} /></div>
        )}
      </div>
      <div className="mt12"><ParcelPicture cm={cm} active={at.dim} /></div>
      <div className="grid3" {...at.bind}>
        <div className="field"><label htmlFor="c-l">L (cm)</label><input id="c-l" data-dim="0:l" className="input" type="number" min="1" value={f.l} onChange={(e) => set("l", e.target.value)} /></div>
        <div className="field"><label htmlFor="c-b">B (cm)</label><input id="c-b" data-dim="0:b" className="input hl" type="number" min="1" value={f.b} onChange={(e) => set("b", e.target.value)} /></div>
        <div className="field"><label htmlFor="c-h">H (cm)</label><input id="c-h" data-dim="0:h" className="input" type="number" min="1" value={f.h} onChange={(e) => set("h", e.target.value)} /></div>
      </div>
      <ParcelWeights actual={pos(f.weightKg)} vol={(cm.l * cm.b * cm.h) / 5000} />
      <div className="res" id="calc-status" aria-live="polite">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="b small">{best ? `${(push ? push === best : best.featured) ? "Recommended" : "Best"}: ${best.carrierName} · ${best.serviceName}` : "Check your final rate"}</div>
          <div className="tiny muted">final price incl. GST</div>
        </div>
        <div style={{ textAlign: "right" }}><div style={{ fontSize: 24, fontWeight: 600 }}>{state === "loading" ? "…" : best ? formatINR(best.total) : "—"}</div></div>
      </div>
      <button className="btn btn-orange btn-block" disabled={state === "loading"}>{state === "loading" ? "Checking…" : "Check rate"}</button>
      {msg && <p className={state === "error" ? "err small mt8" : "small muted mt8"} role={state === "error" ? "alert" : undefined}>{msg}</p>}
    </form>
  );

  const results = state === "done" && offers.length > 0 && (
    <div className="calc-results" aria-label="Courier options">
      {offers.some((o) => o.isDemo) && <p className="tiny muted mb8">Demo rates — live courier accounts are not connected yet.</p>}
      {planInfo && offers.some((o) => o.plans) && <p className="small muted mb8">Every courier at <b>Bronze</b>, <b>Silver</b>, <b>Gold</b> and <b>Platinum</b> prices. When you book, your account's price is used (your best active plan, otherwise Bronze).</p>}
      {(limit && !showAll ? firstWithPush(offers, limit) : offers).map((o) => {
        const logo = carrierLogo(o.carrierCode);
        const expanded = open === o.quoteId;
        return (
          <div key={o.quoteId} className={`card calc-offer${push === o ? " push-on" : ""}`}>
            {push === o && <PushBadge label={pushLabel(o, offers)} />}
            <div className="row between" style={{ gap: 12, alignItems: "center" }}>
              <div className="row" style={{ gap: 12, alignItems: "center", minWidth: 0 }}>
                {logo ? <img className="clogo" src={logo} alt={o.carrierName} /> : <span className="b">{o.carrierName}</span>}
                <div style={{ minWidth: 0 }}>
                  <div className="b small">{o.carrierName} · {o.serviceName}</div>
                  <div className="tiny muted">{o.mode}{o.etaDays ? ` · ETA ${o.etaDays} day${o.etaDays > 1 ? "s" : ""}` : ""} · {(o.chargeableWeightGrams / 1000).toFixed(1)} kg chargeable{o.isPilot ? " · verification service" : ""}{o.partnerCode && !hidePartnerCode ? ` · Partner code ${o.partnerCode}` : ""}</div>
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                {o.payer && o.payer.receiver > 0 ? <>
                  <div className="b" style={{ fontSize: 20 }}>{formatINR(o.payer.receiver)}</div>
                  <div className="tiny" style={{ color: "var(--orange)" }}>Freight payable by receiver</div>
                  <div className="tiny muted">{o.payer.sender > 0 ? `+ ${formatINR(o.payer.sender)} charged to sender` : "Nothing charged to sender"}</div>
                </> : <>
                  <div className="b" style={{ fontSize: 20 }}>{formatINR(o.total)}</div>
                  <div className="tiny muted">incl. GST{o.paymentMode === "cod" ? " · freight paid by sender" : ""}</div>
                </>}
              </div>
            </div>
            {o.plans && <PlanPriceChart plans={o.plans} info={planInfo} name={`${o.carrierName} ${o.serviceName}`} />}
            <div className="row between mt8" style={{ gap: 8 }}>
              <button type="button" className="link small" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : o.quoteId)}>{expanded ? "Hide" : "View"} charges</button>
              {bookHref ? <a className="btn btn-sm btn-orange" href={bookHref(o, f)}>{bookLabel ?? "Book with this courier"}</a> : <a className="btn btn-sm btn-orange" href={`/login/?next=${encodeURIComponent("/portal/orders/new")}`}>Book now</a>}
            </div>
            {expanded && (
              <table className="tbl mt8 calc-breakdown"><tbody>
                {o.lines.map((l) => <tr key={l.code}><td>{l.label}</td><td style={{ textAlign: "right" }}>{formatINR(l.sellPreTax)}</td></tr>)}
                <tr><td>GST</td><td style={{ textAlign: "right" }}>{formatINR(o.gst)}</td></tr>
                <tr><td className="b">Total</td><td className="b" style={{ textAlign: "right" }}>{formatINR(o.total)}</td></tr>
                {o.payer && o.payer.receiver > 0 && <><tr><td>Receiver pays at delivery (FOD)</td><td style={{ textAlign: "right" }}>{formatINR(o.payer.receiver)}</td></tr><tr><td>Sender pays</td><td style={{ textAlign: "right" }}>{formatINR(o.payer.sender)}</td></tr></>}
                <tr><td colSpan={2} className="tiny muted">Quote valid until {new Date(o.expiresAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}. Final charge is based on carrier-measured weight.</td></tr>
              </tbody></table>
            )}
          </div>
        );
      })}
      {limit && !showAll && offers.length > limit && (
        <button type="button" className="btn btn-outline btn-block calc-more" onClick={() => setShowAll(true)}>
          Show more courier partner rates ({offers.length - limit} more)
        </button>
      )}
    </div>
  );

  if (layout === "wide") {
    return (
      <div className={state === "done" ? "calc-wide has-results" : "calc-wide"}>
        <div className="card" style={{ borderRadius: 22, padding: 26, boxShadow: "0 20px 50px rgba(11,31,58,.08)" }}>{form}</div>
        {results}
      </div>
    );
  }
  return (
    <>
      <div className="card" style={{ borderRadius: 22, padding: 26, boxShadow: "0 20px 50px rgba(11,31,58,.08)" }}>{form}</div>
      {results}
    </>
  );
}
