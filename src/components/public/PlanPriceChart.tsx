"use client";
import { formatINR } from "@/lib/money";
import { PLAN_KEYS, type PlanInfoView, type PlanKey } from "@/lib/plans";
import "@/styles/plan-chart.css";

type Priced = { quoteId: string; total: number; payer?: { sender: number; receiver: number } };

const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;

/** The condition (no account) or this account's countdown for one plan — kept short for a phone. */
export function planCondition(info: PlanInfoView[PlanKey]): { text: string; blocked: boolean; active: boolean } {
  if (info.minRechargePaise <= 0) return { text: "No condition", blocked: false, active: true };
  if (info.trialLeft === undefined) return { text: `First ${info.trialShipments}, then ${rupees(info.minRechargePaise)} recharge`, blocked: false, active: false };
  if (info.activated) return { text: "Active", blocked: false, active: true };
  if ((info.trialLeft ?? 0) > 0) return { text: `${info.trialLeft} of ${info.trialShipments} left`, blocked: false, active: false };
  return { text: `Recharge ${rupees(info.minRechargePaise)} to use`, blocked: true, active: false };
}

/**
 * One courier's Bronze, Silver, Gold and Platinum prices in one compact strip (owner 2026-12-04), each with its condition or
 * this account's countdown and the saving against Bronze. With onSelect the customer picks the plan for the shipment;
 * a plan whose trial is used can't be picked until the recharge.
 */
export function PlanPriceChart({ plans, info, selected, onSelect, name }: {
  plans: Partial<Record<PlanKey, Priced>>; info?: PlanInfoView | null; selected?: string | null; onSelect?: (quoteId: string) => void; name?: string;
}) {
  const keys = PLAN_KEYS.filter((k) => plans[k]);
  if (keys.length < 2) return null;
  const price = (v: Priced) => (v.payer && v.payer.receiver > 0 ? v.payer.receiver : v.total);
  const bronze = plans.bronze ? price(plans.bronze) : null;
  return (
    <div className="ppc" style={{ ["--n" as string]: keys.length }} role={onSelect ? "radiogroup" : "group"} aria-label={`${name ?? "Price"}: ${keys.map((k) => info?.[k].label ?? k).join(", ")}`}>
      {keys.map((k) => {
        const v = plans[k]!;
        const cond = info ? planCondition(info[k]) : null;
        const on = !!selected && selected === v.quoteId;
        const p = price(v);
        const save = bronze != null && k !== "bronze" && bronze > p ? bronze - p : 0;
        const body = (
          <>
            <span className="ppc-l"><span className={`ppc-d ${k}`} aria-hidden="true" />{info?.[k].label ?? k}{on && <span className="ppc-ck" aria-hidden="true">✓</span>}</span>
            <span className="ppc-p">{formatINR(p)}</span>
            {save > 0 && <span className="ppc-s">Save {formatINR(save)}</span>}
            {cond && <span className={`ppc-c${cond.blocked ? " bad" : cond.active && info?.[k].trialLeft !== undefined && info[k].minRechargePaise > 0 ? " ok" : ""}`}>{cond.text}</span>}
          </>
        );
        if (!onSelect) return <div key={k} className="ppc-t">{body}</div>;
        return (
          <button key={k} type="button" role="radio" aria-checked={on} disabled={cond?.blocked} className={`ppc-t${on ? " on" : ""}`}
            title={cond?.blocked ? `Recharge ${rupees(info![k].minRechargePaise)} or more to book on ${info![k].label}` : undefined}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onSelect(v.quoteId); }}>
            {body}
          </button>
        );
      })}
    </div>
  );
}
