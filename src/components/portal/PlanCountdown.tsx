import Link from "next/link";
import type { PlanBook } from "@/server/plans";

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;

/** One line: each conditional plan's countdown (Platinum / Gold / Silver) or "active", with recharge links. Bronze has no condition. */
export function PlanCountdown({ book, recharge = true }: { book: PlanBook; recharge?: boolean }) {
  if (!book.offered) return null;
  const parts = (["platinum", "gold", "silver"] as const).map((k) => {
    const st = book.plans[k];
    if (st.rule.minRechargePaise <= 0) return null;
    return (
      <span key={k}>
        <span className={`plan-badge plan-${k}`}>{st.label}</span>{" "}
        {st.activated ? <b className="t-credit">active</b>
          : st.trialLeft > 0 ? <>{st.trialLeft} of {st.rule.trialShipments} shipments left</>
            : <b className="err">shipments used — recharge {inr(st.rule.minRechargePaise)}</b>}
        {recharge && !st.activated && <> (<Link className="link-navy" href={`/portal/billing/passbook/?recharge=1&amount=${Math.ceil(st.rule.minRechargePaise / 100)}&next=plan`}>recharge {inr(st.rule.minRechargePaise)} to activate</Link>)</>}
      </span>
    );
  }).filter(Boolean);
  return (
    <>
      {parts.map((p, i) => <span key={i}>{i > 0 && " · "}{p}</span>)}
      {" · "}<span className="plan-badge plan-bronze">Bronze</span> no condition
    </>
  );
}
