"use client";
import { formatINR } from "@/lib/money";
import { PLAN_KEYS, type PlanInfoView, type PlanKey } from "@/lib/plans";

type Priced = { quoteId: string; total: number; payer?: { sender: number; receiver: number } };

const COLORS: Record<PlanKey, { bg: string; fg: string; bd: string }> = {
  bronze: { bg: "#fbf1e8", fg: "#8a4b1c", bd: "#e3b68f" },
  silver: { bg: "#f2f4f7", fg: "#475467", bd: "#c5ccd6" },
  gold: { bg: "#fff8e1", fg: "#8a6100", bd: "#e8c45a" },
};
const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;

/** The condition (no account) or this account's countdown for one plan. */
export function planCondition(info: PlanInfoView[PlanKey]): { text: string; blocked: boolean; active: boolean } {
  if (info.minRechargePaise <= 0) return { text: "No condition", blocked: false, active: true };
  if (info.trialLeft === undefined) return { text: `First ${info.trialShipments} on any recharge, then recharges of ${rupees(info.minRechargePaise)}+`, blocked: false, active: false };
  if (info.activated) return { text: "Active", blocked: false, active: true };
  if ((info.trialLeft ?? 0) > 0) return { text: `${info.trialLeft} of ${info.trialShipments} left`, blocked: false, active: false };
  return { text: `Used — recharge ${rupees(info.minRechargePaise)}`, blocked: true, active: false };
}

/**
 * One courier's price on Bronze, Silver and Gold, side by side (owner 2026-12-03), with each plan's condition or
 * countdown. With onSelect the customer picks the plan for this shipment; a plan whose trial is used can't be picked.
 */
export function PlanPriceChart({ plans, info, selected, onSelect, name, own }: {
  plans: Partial<Record<PlanKey, Priced>>; info?: PlanInfoView | null; selected?: string | null; onSelect?: (quoteId: string) => void; name?: string;
  /** the account's own price (a client's own % or Flat plan), shown first as "Your price" */
  own?: Priced | null;
}) {
  const keys = PLAN_KEYS.filter((k) => plans[k]);
  if (keys.length < 2) return null;
  const cols = keys.length + (own ? 1 : 0);
  const ownOn = !!own && !!selected && selected === own.quoteId;
  const ownBody = own && (
    <>
      <span style={{ display: "block", fontSize: 11, fontWeight: 700, letterSpacing: ".04em", textTransform: "uppercase", color: "#0b1f3a" }}>Your price</span>
      <span style={{ display: "block", fontSize: 16, fontWeight: 700, color: "#0b1f3a" }}>{formatINR(own.payer && own.payer.receiver > 0 ? own.payer.receiver : own.total)}</span>
      <span style={{ display: "block", fontSize: 11, lineHeight: 1.3, color: "#475467" }}>Your special rate</span>
    </>
  );
  const ownStyle: React.CSSProperties = { textAlign: "left", padding: "6px 8px", borderRadius: 10, background: "#eef4ff", border: `${ownOn ? 2 : 1}px solid ${ownOn ? "#f26b1d" : "#b2c7ef"}`, minWidth: 0 };
  return (
    <div role={onSelect ? "radiogroup" : undefined} aria-label={`${name ?? "Price"} on each plan`} style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 6, marginTop: 8 }}>
      {own && (onSelect
        ? <button type="button" role="radio" aria-checked={ownOn} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onSelect(own.quoteId); }} style={{ ...ownStyle, cursor: "pointer", font: "inherit" }}>{ownBody}</button>
        : <div style={ownStyle}>{ownBody}</div>)}
      {keys.map((k) => {
        const v = plans[k]!;
        const c = COLORS[k];
        const cond = info ? planCondition(info[k]) : null;
        const on = !!selected && selected === v.quoteId;
        const price = v.payer && v.payer.receiver > 0 ? v.payer.receiver : v.total;
        const body = (
          <>
            <span style={{ display: "block", fontSize: 11, fontWeight: 700, letterSpacing: ".04em", textTransform: "uppercase", color: c.fg }}>{info?.[k].label ?? k}</span>
            <span style={{ display: "block", fontSize: 16, fontWeight: 700, color: "#0b1f3a" }}>{formatINR(price)}</span>
            {cond && <span style={{ display: "block", fontSize: 11, lineHeight: 1.3, color: cond.blocked ? "#b42318" : cond.active && info?.[k].trialLeft !== undefined ? "#067647" : "#475467" }}>{cond.text}</span>}
          </>
        );
        const style: React.CSSProperties = { textAlign: "left", padding: "6px 8px", borderRadius: 10, background: c.bg, border: `${on ? 2 : 1}px solid ${on ? "#f26b1d" : c.bd}`, opacity: cond?.blocked ? 0.6 : 1, minWidth: 0 };
        if (!onSelect) return <div key={k} style={style}>{body}</div>;
        return (
          <button key={k} type="button" role="radio" aria-checked={on} disabled={cond?.blocked} title={cond?.blocked ? `Recharge ${rupees(info![k].minRechargePaise)} or more in one go to book on ${info![k].label}` : undefined}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onSelect(v.quoteId); }} style={{ ...style, cursor: cond?.blocked ? "not-allowed" : "pointer", font: "inherit" }}>
            {body}
          </button>
        );
      })}
    </div>
  );
}
