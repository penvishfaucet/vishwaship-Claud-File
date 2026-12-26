"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { bookingFetch } from "@/lib/booking-fetch";
import { formatINR } from "@/lib/money";
import { carrierLogo } from "@/lib/site";
import { PLAN_LABEL, type PlanInfoView, type PlanKey } from "@/lib/plans";
import { PlanPriceChart } from "@/components/public/PlanPriceChart";
import { bestCarrierOf, BuyerInsight, CarrierInsight, statFor, useInsights, type Scores } from "@/components/portal/DeliveryInsights";
import { carrierKey } from "@/lib/carrier-key";
import { SellerCodConfirm } from "@/components/portal/SellerCodConfirm";
import { orderText, sortForDisplay, pushLabel, pushedOffer } from "@/lib/push-courier";
import { PushBadge } from "@/components/PushBadge";
import { LiteBreakup, useLite } from "@/components/portal/lite/Lite";

type Offer = { push?: boolean; quoteId: string; carrierCode: string; carrierName: string; serviceName: string; mode: string; etaDays?: number; chargeableWeightGrams: number; total: number; isDemo: boolean; isPilot?: boolean; partnerCode?: string | null; pending?: string | null; warning?: string | null; payer?: { sender: number; receiver: number }; plan?: PlanKey | null; plans?: Partial<Record<PlanKey, Offer>>; scores?: Scores };

export function BookExisting({ orderId, held, sellerConfirmId = null, storeName, autoAssign = false, pin = "", mobile = "", cod = false }: { orderId: string; held: boolean; sellerConfirmId?: string | null; storeName?: string; autoAssign?: boolean; pin?: string; mobile?: string; cod?: boolean }) {
  const router = useRouter();
  // Franchise Lite: prices carry the account's own margin; the wallet still pays our price
  const lite = useLite();
  const price = (o: Offer) => ((o.payer?.receiver ?? 0) > 0 ? o.total : lite.price(o.total));
  const [auto, setAuto] = useState<{ quoteId: string; carrierName: string; serviceName: string; total: number; reason: string } | null>(null);
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [planInfo, setPlanInfo] = useState<PlanInfoView | null>(null);
  // each courier on Bronze / Silver / Gold (owner 2026-12-03): every price is its own bookable quote
  const variants = (o: Offer): Offer[] => o.plans ? (Object.values(o.plans).filter(Boolean) as Offer[]) : [o];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // delivery / pickup / RTO record of each courier on this PIN, and the buyer's COD record (once rates are shown)
  const insights = useInsights(pin, mobile, !!offers);
  const push = pushedOffer(offers ?? []); // our Delhivery B2C: green card (owner 2026-12-26)
  const best = bestCarrierOf(offers ?? [], insights);
  if (held) return (
    <div className="note small">
      <p style={{ margin: 0 }}>Waiting for the buyer to confirm this COD order on WhatsApp. It can be booked once confirmed.</p>
      {sellerConfirmId && <div className="row wrap" style={{ gap: 8, marginTop: 8, alignItems: "center" }}>
        <span className="muted">Already spoke to the buyer (e.g. on a call)? Confirm it yourself and ship now:</span>
        <SellerCodConfirm confirmationId={sellerConfirmId} orderId={orderId} storeName={storeName} className="btn btn-sm btn-orange" />
      </div>}
    </div>
  );
  async function quote() {
    setBusy(true); setErr(null);
    const r = await fetch(`/api/portal/orders/${orderId}/quote`, { method: "POST" });
    const j = await r.json(); setBusy(false);
    if (!r.ok) { setErr(j.error?.message ?? "Could not get rates"); return; }
    // Delhivery B2C first (owner 2026-12-26), then cheapest; unavailable last (owner 2026-11-30)
    const list = sortForDisplay(j.offers as Array<{ quoteId: string; total: number; pending?: string | null; warning?: string | null; featured?: boolean; push?: boolean }>);
    setOffers(list as typeof j.offers); setPlanInfo(j.plans ?? null); setSel((pushedOffer(list) ?? list.find((o) => !o.pending && !o.warning) ?? list.find((o) => !o.pending))?.quoteId ?? null);
  }
  async function runAuto() {
    setBusy(true); setErr(null);
    const r = await fetch(`/api/portal/orders/${orderId}/auto-assign`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ book: false }) });
    const j = await r.json(); setBusy(false);
    if (!r.ok) { setErr(j.error?.message ?? "Could not auto-assign"); return; }
    setAuto(j); setSel(j.quoteId);
  }
  async function book(quoteId = sel) {
    setBusy(true); setErr(null);
    const r = await bookingFetch(`/api/portal/orders/${orderId}/book`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteId }) });
    const j = await r.json(); setBusy(false);
    if (j.error?.code === "price_changed") {
      if (confirm(lite.on ? `The courier's price changed. The new price is ${formatINR(lite.price(j.error.newTotal))}. Book at this price?` : `${j.error.message}

Book at ${formatINR(j.error.newTotal)}?`)) return book(j.error.newQuoteId);
      setErr("Not booked — the courier's price changed. Confirm the new price or choose another courier."); return;
    }
    // the courier refused this PIN: show fresh rates (it is no longer offered here) with the reason
    if (j.error?.code === "not_serviceable") { setAuto(null); await quote(); setErr(j.error.message); return; }
    if (!r.ok && r.status !== 202) { setErr(j.error?.message ?? "Booking failed"); return; }
    router.refresh();
  }
  return (
    <section className="card mb16" style={{ padding: 16 }}>
      <div className="row between wrap" style={{ gap: 8 }}><b>Courier not assigned yet</b>{!offers && !auto && <span className="row" style={{ gap: 8 }}>{autoAssign && <button className="btn btn-navy btn-sm" onClick={runAuto} disabled={busy}>Auto-assign</button>}<button className="btn btn-orange btn-sm" onClick={quote} disabled={busy}>{busy ? "Getting rates…" : "Assign Courier"}</button></span>}</div>
      {auto && !offers && (
        <div className="note small mt8">
          <b>{auto.carrierName} · {auto.serviceName}</b> — {formatINR(lite.price(auto.total))} incl. GST
          <div className="tiny muted" style={{ margin: "4px 0 8px" }}>Why: {auto.reason}</div>
          <span className="row" style={{ gap: 8 }}><button className="btn btn-orange btn-sm" disabled={busy} onClick={() => book(auto.quoteId)}>{busy ? "Booking…" : `Book with ${auto.carrierName}`}</button><button className="btn btn-outline btn-sm" disabled={busy} onClick={() => { setAuto(null); quote(); }}>Choose another courier</button></span>
        </div>
      )}
      {offers && offers.length === 0 && <p className="small muted">No courier services this route.</p>}
      {offers && offers.length > 0 && (
        <>
          <div className="row between wrap mt12" style={{ gap: 8 }}>
            <span className="tiny muted">Order: {orderText(offers)}</span>
            <button className="btn btn-orange btn-sm" onClick={() => book()} disabled={busy || !sel}>{busy ? "Booking…" : "Assign Courier & Book"}</button>
          </div>
          <BuyerInsight buyer={insights?.buyer ?? null} cod={cod} />
          <div className="col mt12" style={{ gap: 8 }} role="radiogroup" aria-label="Courier options">
            {offers.map((o) => {
              const mine = variants(o).find((v) => v.quoteId === sel);
              const shown = mine ?? o;
              return (
              <div key={o.quoteId} className={`ropt${mine ? " on" : ""}${push === o ? " push-on" : ""}`} style={{ marginBottom: 0 }}>
              {push === o && <PushBadge label={pushLabel(o, offers)} />}
              <label style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 0 }}>
                <input type="radio" name="q" checked={!!mine} onChange={() => setSel(o.quoteId)} disabled={!!o.pending} />
                {carrierLogo(o.carrierCode) && <img className="clogo-sm" src={carrierLogo(o.carrierCode)!} alt="" />}
                <span style={{ flex: 1 }}><b className="small">{o.carrierName} · {o.serviceName}</b><span className="tiny muted" style={{ display: "block" }}>{o.mode}{o.etaDays ? ` · ETA ${o.etaDays}d` : ""} · {(o.chargeableWeightGrams / 1000).toFixed(1)} kg{o.isDemo ? " · demo" : ""}{o.isPilot ? " · verification" : ""}{o.partnerCode ? ` · Partner code ${o.partnerCode}` : ""}</span>{(insights || o.scores) && <CarrierInsight stat={statFor(insights, o.carrierCode)} best={best === carrierKey(o.carrierCode)} scores={o.scores} />}{o.pending && <span className="tiny" role="note" style={{ display: "block", color: "#a83a00", fontWeight: 600 }}>Rate pending confirmation — {o.pending}. Not bookable yet.</span>}{o.warning && <span className="tiny" role="note" style={{ display: "block", color: "#a83a00", fontWeight: 600 }}>⚠ {o.warning}</span>}</span>
                <b>{formatINR(price(shown))}{shown.plan && o.plans && !lite.on ? <span className="tiny muted" style={{ display: "block", fontWeight: 400 }}>{PLAN_LABEL[shown.plan]} plan</span> : null}</b>
              </label>
              {lite.on && <LiteBreakup payable={shown.total} fod={(shown.payer?.receiver ?? 0) > 0} />}
              {o.plans && !o.pending && !lite.on && <PlanPriceChart plans={o.plans} info={planInfo} name={`${o.carrierName} ${o.serviceName}`} selected={mine?.quoteId ?? null} onSelect={setSel} />}
              </div>
              );
            })}
          </div>
          <button className="btn btn-orange mt12" onClick={() => book()} disabled={busy || !sel}>{busy ? "Booking…" : "Assign Courier & Book"}</button>
        </>
      )}
      {err && <p className="err small" role="alert">{err}</p>}
    </section>
  );
}
