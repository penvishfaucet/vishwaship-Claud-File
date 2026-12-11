"use client";

import { useMemo, useState } from "react";
import { formatINR, pctOf } from "@/lib/money";

/** One courier service from a live rate check, as the Admin Rate Calculator needs it (paise / bps). */
export interface RateCalcRow {
  key: string;
  carrierName: string;
  serviceName: string;
  /** Courier partner code of the account the rate came from (e.g. VISW001B2C); null for a direct courier account. */
  partnerCode: string | null;
  /** Adapter the rate came from (Admin only). */
  source: string;
  etaDays: number | null;
  chargeableGrams: number;
  /** What Vishwaship pays the courier, before GST. */
  costPreTax: number;
  eligibleCostPreTax: number;
  passThroughPreTax: number;
  gstBps: number;
  /** Default margin of this courier (Admin → Pricing), without the safety uplift. */
  defaultMarginBps: number;
  /** Safety uplift added before the margin (Velocity, Shypfy B2B), 0 if none. */
  upliftBps: number;
  /** Price the system shows today (website / portal Rate Calculator, booking), incl. GST. */
  systemTotal: number;
  pending: string | null;
  warning: string | null;
}

/** Same math as booking (src/server/pricing/engine.ts priceQuote + withBaseUplift): margin on the whole courier subtotal, GST once. */
export function priceAt(r: RateCalcRow, marginBps: number) {
  const combined = r.upliftBps ? Math.round(((10_000 + r.upliftBps) * (10_000 + marginBps)) / 10_000) - 10_000 : marginBps;
  const subtotal = r.eligibleCostPreTax + pctOf(r.eligibleCostPreTax, combined) + r.passThroughPreTax;
  const gst = pctOf(subtotal, r.gstBps);
  return { subtotal, gst, total: subtotal + gst };
}

const pct = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

export function RateCalculator({ rows, initialAdj }: { rows: RateCalcRow[]; initialAdj: number }) {
  const [adj, setAdj] = useState(String(initialAdj));
  const [sort, setSort] = useState<"price" | "cost" | "profit">("price");
  const adjBps = Math.max(-10_000, Math.min(10_000, Math.round((Number(adj) || 0) * 100)));

  const priced = useMemo(() => rows.map((r) => {
    const marginBps = Math.max(0, Math.min(50_000, r.defaultMarginBps + adjBps)); // never below the courier's cost
    const p = priceAt(r, marginBps);
    const courierWithGst = r.costPreTax + pctOf(r.costPreTax, r.gstBps);
    return { r, marginBps, ...p, courierWithGst, profit: p.subtotal - r.costPreTax, diff: p.total - r.systemTotal };
  }).sort((a, b) => sort === "cost" ? a.r.costPreTax - b.r.costPreTax : sort === "profit" ? b.profit - a.profit : a.total - b.total), [rows, adjBps, sort]);

  const nudge = (d: number) => setAdj(String(Math.round(((Number(adj) || 0) + d) * 100) / 100));

  return (
    <section className="card mb16" style={{ padding: 18 }}>
      <div className="row wrap" style={{ gap: 12, alignItems: "end", marginBottom: 12 }}>
        <div className="field">
          <label htmlFor="rcadj">Margin change (± % points on every courier&apos;s default)</label>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => nudge(-1)} aria-label="1% less">−1</button>
            <input id="rcadj" className="input" type="number" step="0.5" min={-100} max={100} value={adj} onChange={(e) => setAdj(e.target.value)} style={{ maxWidth: 100, textAlign: "center" }} />
            <button type="button" className="btn btn-sm btn-outline" onClick={() => nudge(1)} aria-label="1% more">+1</button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAdj("0")}>Default</button>
          </div>
        </div>
        <div className="field">
          <label htmlFor="rcsort">Sort by</label>
          <select id="rcsort" className="select" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="price">New price (low → high)</option>
            <option value="cost">Courier cost (low → high)</option>
            <option value="profit">Our profit (high → low)</option>
          </select>
        </div>
        <p className="tiny muted" style={{ margin: 0, maxWidth: 420 }}>
          {adjBps === 0 ? "At the default margins: New price = what the system shows today." : `${adjBps > 0 ? "+" : ""}${pct(adjBps)} on every courier's default margin. A margin never goes below 0%, so a price is never below the courier's cost.`}
        </p>
      </div>

      <div className="tbl-wrap"><table className="tbl">
        <thead><tr>
          <th>Courier / service</th>
          <th>Partner code</th>
          <th>Weight</th>
          <th style={{ textAlign: "right" }}>Courier cost<div className="tiny muted">partner panel rate (before GST) / we pay incl. GST</div></th>
          <th style={{ textAlign: "right" }}>System shows<div className="tiny muted">default margin, incl. GST</div></th>
          <th style={{ textAlign: "right" }}>Margin<div className="tiny muted">default → new</div></th>
          <th style={{ textAlign: "right" }}>New price<div className="tiny muted">incl. GST</div></th>
          <th style={{ textAlign: "right" }}>Our profit<div className="tiny muted">excl. GST</div></th>
        </tr></thead>
        <tbody>{priced.map(({ r, marginBps, total, courierWithGst, profit, diff }) => (
          <tr key={r.key}>
            <td className="small b">{r.carrierName}
              <div className="tiny muted">{r.serviceName}{r.etaDays != null ? ` · ${r.etaDays} day${r.etaDays === 1 ? "" : "s"}` : ""}</div>
              {r.pending && <div className="tiny err">{r.pending}</div>}
              {r.warning && <div className="tiny muted" title={r.warning}>⚠ refused this PIN before</div>}
            </td>
            <td className="small"><b>{r.partnerCode ?? "Direct"}</b><div className="tiny muted">{r.source}</div></td>
            <td className="small">{r.chargeableGrams / 1000} kg</td>
            <td className="small" style={{ textAlign: "right" }}>{formatINR(r.costPreTax)}<div className="tiny muted">{formatINR(courierWithGst)}</div></td>
            <td className="small" style={{ textAlign: "right" }}>{formatINR(r.systemTotal)}</td>
            <td className="small" style={{ textAlign: "right" }}>{pct(r.defaultMarginBps)} → <b>{pct(marginBps)}</b>{r.upliftBps ? <div className="tiny muted">+{pct(r.upliftBps)} safety uplift</div> : null}</td>
            <td className="small b" style={{ textAlign: "right" }}>{formatINR(total)}
              {diff !== 0 && <div className="tiny" style={{ color: diff > 0 ? "#b45309" : "#047857" }}>{diff > 0 ? "+" : "−"}{formatINR(Math.abs(diff))} vs system</div>}
            </td>
            <td className="small" style={{ textAlign: "right", color: profit > 0 ? "#047857" : undefined }}>{formatINR(profit)}
              <div className="tiny muted">{r.costPreTax ? pct(Math.round((profit * 10_000) / r.costPreTax)) : "—"} on cost</div>
            </td>
          </tr>
        ))}</tbody>
      </table></div>
      <p className="tiny muted" style={{ marginTop: 6 }}>
        Courier cost = the courier partner&apos;s live rate for this parcel (freight, fuel, COD and other charges). System shows = the price on the website and
        portal Rate Calculator and at booking for an account on the default margins. New price uses the same math as booking. Nothing is saved — to give a
        customer these prices, use Rate Charts → Activate with the same %.
      </p>
    </section>
  );
}
