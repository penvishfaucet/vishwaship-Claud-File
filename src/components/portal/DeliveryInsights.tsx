"use client";
import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck, ShieldQuestion, UserRound } from "lucide-react";
import { carrierKey } from "@/lib/carrier-key";

export type CarrierStat = { carrierCode: string; carrierName: string; delivered: number; rto: number; finished: number; deliveredPct: number; rtoPct: number; pickupDue?: number; pickedUp?: number; pickupPct?: number | null; scope: "pin" | "area" };
export type CodRisk = "new" | "low" | "medium" | "high";
export type BuyerStat = { orders: number; finished: number; delivered: number; returned: number; codOrders: number; codDelivered: number; codReturned: number; codRejectedOnWhatsapp: number; acceptPct: number | null; label: "new" | "trusted" | "watch" | "risky"; codRisk?: CodRisk };
export type Insights = { carriers: Record<string, CarrierStat>; buyer: BuyerStat | null };
/** Courier scores out of 5 from a courier partner's rate reply (only what it states). */
export type Scores = { delivery?: number; pickup?: number; rto?: number; overall?: number } | null | undefined;

/** Loads delivery insights for the delivery PIN and the buyer's mobile (cached by the browser and the server for 5 minutes). */
export function useInsights(pin: string, mobile: string, on: boolean) {
  const [data, setData] = useState<Insights | null>(null);
  useEffect(() => {
    if (!on || !/^[1-9]\d{5}$/.test(pin)) return;
    let live = true;
    fetch(`/api/portal/insights/?pin=${pin}&mobile=${encodeURIComponent(mobile.replace(/\D/g, "").slice(-10))}`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (live && j) setData(j); }).catch(() => undefined);
    return () => { live = false; };
  }, [pin, mobile, on]);
  return data;
}

/** Our history for this courier on the PIN, whichever courier partner the rate came from. */
export const statFor = (ins: Insights | null, carrierCode: string) => ins?.carriers[carrierKey(carrierCode)];

/**
 * The courier that delivers best on this PIN among the offers: our own history first (≥ 5 finished shipments, at least
 * two couriers to compare), else the courier partner's delivery score. null when there is nothing to compare.
 */
export function bestCarrierOf(offers: Array<{ carrierCode: string; scores?: Scores }>, ins: Insights | null): string | null {
  const keys = [...new Set(offers.map((o) => carrierKey(o.carrierCode)))];
  const ours = keys.map((k) => ins?.carriers[k]).filter((s): s is CarrierStat => !!s && s.finished >= 5);
  if (ours.length > 1) return carrierKey(ours.sort((a, b) => b.deliveredPct - a.deliveredPct || a.rtoPct - b.rtoPct)[0].carrierCode);
  const scored = keys.map((k) => ({ k, d: offers.find((o) => carrierKey(o.carrierCode) === k && o.scores?.delivery != null)?.scores?.delivery })).filter((x): x is { k: string; d: number } => x.d != null);
  if (scored.length > 1) { scored.sort((a, b) => b.d - a.d); if (scored[0].d > scored[1].d) return scored[0].k; }
  return null;
}

const LABEL = {
  new: { text: "New buyer", cls: "new", Icon: ShieldQuestion, tip: "No delivery history on Vishwaship yet." },
  trusted: { text: "Trusted buyer", cls: "ok", Icon: ShieldCheck, tip: "Usually accepts delivery." },
  watch: { text: "Watch", cls: "warn", Icon: ShieldQuestion, tip: "Mixed history — confirm before shipping COD." },
  risky: { text: "High RTO risk", cls: "bad", Icon: ShieldAlert, tip: "Often refuses or returns — prefer prepaid." },
} as const;

const COD_RISK = {
  new: { text: "COD risk: not known", cls: "new", tip: "No COD order to this buyer yet." },
  low: { text: "COD risk: Low", cls: "ok", tip: "Usually accepts COD orders." },
  medium: { text: "COD risk: Medium", cls: "warn", tip: "Has returned or refused COD before — confirm on WhatsApp first." },
  high: { text: "COD risk: High", cls: "bad", tip: "Often returns or refuses COD — ask for Prepaid." },
} as const;

/** Buyer card shown above the courier list: COD risk (Low / Medium / High) with counts, and the delivery record. */
export function BuyerInsight({ buyer, cod }: { buyer: BuyerStat | null; cod: boolean }) {
  if (!buyer) return null;
  const l = LABEL[buyer.label];
  const r = buyer.codRisk ? COD_RISK[buyer.codRisk] : null;
  // the card's colour follows the COD risk when there is COD history, else the delivery record
  const cls = r && buyer.codRisk !== "new" ? r.cls : l.cls;
  const Icon = cls === "ok" ? ShieldCheck : cls === "bad" ? ShieldAlert : ShieldQuestion;
  const take = buyer.acceptPct;
  const codBad = buyer.codReturned + buyer.codRejectedOnWhatsapp;
  return (
    <div className={`di-buyer ${cls}`} role="note">
      <span className="di-ic"><Icon size={22} aria-hidden /></span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="di-top"><UserRound size={14} aria-hidden /> <b>Buyer record</b>
          {r && <span className={`di-chip ${r.cls}`}>{r.text}</span>}
          {buyer.label !== "new" && <span className={`di-chip ${l.cls}`}>{l.text}</span>}
        </div>
        {buyer.label === "new" && buyer.codRisk !== "high" && buyer.codRisk !== "medium" ? <p>{l.tip}{cod ? " For a first COD order, WhatsApp COD confirmation helps." : ""}</p> : (
          <>
            {take != null && <div className="di-bar" aria-hidden><i style={{ width: `${take}%` }} /></div>}
            <p>
              {r && buyer.codRisk !== "new" && <><b>COD:</b> {buyer.codDelivered} delivered, {buyer.codReturned} returned{buyer.codRejectedOnWhatsapp ? `, ${buyer.codRejectedOnWhatsapp} refused on WhatsApp` : ""} (of {buyer.codDelivered + codBad}). {r.tip} </>}
              {take != null && <><b>{take}%</b> of all orders accepted · {buyer.delivered} of {buyer.finished + buyer.codRejectedOnWhatsapp} taken{buyer.returned ? `, ${buyer.returned} returned` : ""}.</>}
            </p>
          </>
        )}
        <p className="tiny muted" style={{ marginTop: 2 }}>From this mobile number&apos;s shipments across Vishwaship (counts only).</p>
      </div>
    </div>
  );
}

const tone = (pct: number) => (pct >= 90 ? "g" : pct >= 75 ? "a" : "r");
const sTone = (n: number) => (n >= 4 ? "g" : n >= 3 ? "a" : "r");

/** Line under a courier rate: delivery, RTO and pickup rate on this PIN (or area) from our history, plus the courier partner's scores. */
export function CarrierInsight({ stat, best, scores }: { stat?: CarrierStat; best: boolean; scores?: Scores }) {
  const sc = scores && (scores.delivery != null || scores.pickup != null || scores.rto != null || scores.overall != null) ? scores : null;
  return (
    <span className={`di-line${best ? " best" : ""}`}>
      {stat ? (
        <>
          <span className={tone(stat.deliveredPct)}>Delivered {stat.deliveredPct}%</span>
          <span> · RTO {stat.rtoPct}%</span>
          {stat.pickupPct != null && <span> · Pickup {stat.pickupPct}%</span>}
          <span className="muted"> · {stat.finished} shipments {stat.scope === "pin" ? "to this PIN" : "in this area"}</span>
        </>
      ) : !sc ? <span className="muted">New on this PIN — no delivery history yet</span> : null}
      {best && <span className="di-best">Best delivery here</span>}
      {sc && (
        <span className="di-scores" title="Courier scores for this PIN from the courier partner, out of 5 (higher is better)">
          {!stat && <span className="muted">No history with us yet · </span>}
          Courier score (of 5):
          {sc.delivery != null && <> delivery <b className={sTone(sc.delivery)}>{sc.delivery}</b></>}
          {sc.pickup != null && <> · pickup <b className={sTone(sc.pickup)}>{sc.pickup}</b></>}
          {sc.rto != null && <> · RTO <b className={sTone(sc.rto)}>{sc.rto}</b></>}
          {sc.overall != null && <> · overall <b className={sTone(sc.overall)}>{sc.overall}</b></>}
        </span>
      )}
    </span>
  );
}
