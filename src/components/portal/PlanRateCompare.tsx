"use client";
import { useState } from "react";
import { RateCalculator } from "@/components/public/RateCalculator";
import { PLAN_KEYS, PLAN_LABEL, type PlanKey } from "@/lib/plans";

/** Rate Calculator at any plan's prices, so a customer can compare Bronze / Silver / Gold. Booking always uses their own plan. */
export function PlanRateCompare({ current, origin }: { current: string; origin?: string }) {
  const [plan, setPlan] = useState<PlanKey>(PLAN_KEYS.includes(current as PlanKey) ? (current as PlanKey) : "platinum");
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="pills" role="tablist" aria-label="Plan prices">
        {PLAN_KEYS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={plan === k} className={plan === k ? "pill on" : "pill"} onClick={() => setPlan(k)}>
            {PLAN_LABEL[k]}{k === current ? " (your plan)" : ""}
          </button>
        ))}
      </div>
      <p className="tiny muted" style={{ margin: 0 }}>{plan === current ? "Your plan's prices — the same you pay when booking." : `${PLAN_LABEL[plan]} plan prices, for comparison. Bookings are charged at your own plan's prices until your plan changes.`}</p>
      <RateCalculator key={plan} scope="portal" layout="wide" initial={origin ? { origin } : undefined} endpoint={`/api/portal/quote?plan=${plan}`} />
    </div>
  );
}
