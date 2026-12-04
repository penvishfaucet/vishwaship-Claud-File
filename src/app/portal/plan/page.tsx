import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { Download } from "lucide-react";
import { portalContext } from "@/server/portal/context";
import { getDb, schema } from "@/server/db/client";
import { planBook } from "@/server/plans";
import { redirect } from "next/navigation";
import { PLAN_KEYS, PLAN_LABEL, PLANS_ON } from "@/lib/plans";
import { PlanRateCompare } from "@/components/portal/PlanRateCompare";
import { PlanBadge } from "@/components/PlanBadge";

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;
const rechargeHref = (paise: number) => `/portal/billing/passbook/?recharge=1${paise > 0 ? `&amount=${Math.ceil(paise / 100)}` : ""}&next=plan`;

/** My Plan: the account's plan badge, the four plans, their conditions and this account's countdown on each. The plan is chosen per shipment. */
export default async function MyPlanPage() {
  if (!PLANS_ON) redirect("/portal/rates/"); // plans switched off (owner 2026-12-04)
  const ctx = await portalContext();
  const book = await planBook(ctx.org.id);
  const db = await getDb();
  const [wh] = await db.select({ pincode: schema.warehouses.pincode }).from(schema.warehouses).where(and(eq(schema.warehouses.orgId, ctx.org.id), eq(schema.warehouses.active, true))).limit(1);
  const blurb: Record<string, string> = {
    bronze: "Ship right away — no condition.",
    silver: "Lower prices for regular shippers.",
    gold: "Even lower prices for growing businesses.",
    platinum: "Our best prices on every courier.",
  };

  if (!book.offered) {
    return (
      <>
        <div className="page-h"><div><h1>My Plan</h1></div></div>
        <section className="card" style={{ padding: 16 }}>
          <p className="small" style={{ margin: 0 }}>Your account has its own special prices, so Bronze / Silver / Gold plans do not apply. See your prices in the <Link className="link-navy" href="/portal/tools/price-list/">Rate Chart</Link>.</p>
        </section>
      </>
    );
  }

  return (
    <>
      <div className="page-h">
        <div>
          <h1>My Plan</h1>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Every courier has a Bronze, Silver, Gold and Platinum price. Compare them in the Rate Calculator and pick one each time you book.</p>
        </div>
        <div className="actions"><Link className="btn btn-orange" href="/portal/billing/passbook/?recharge=1">Recharge wallet</Link></div>
      </div>

      <section className="card mb16 plan-hero" aria-label="Your plan">
        <PlanBadge plan={book.defaultPlan} size="lg" />
        <div className="plan-hero-t">
          <span className="tiny muted">Your account</span>
          <b>{book.defaultPlan === "bronze" ? "You are on Bronze — no condition, ship any time." : `${PLAN_LABEL[book.defaultPlan]} plan is active on your account.`}</b>
          <span className="small muted">{book.defaultPlan === "platinum" ? "You get our lowest prices on every courier." : "Activate a higher plan below for lower prices."}</span>
        </div>
      </section>

      <div className="plan-cards mb16">
        {[...PLAN_KEYS].reverse().map((k) => {
          const st = book.plans[k];
          const r = st.rule;
          const free = r.minRechargePaise <= 0;
          return (
            <section key={k} id={k} className={`plan-card${st.activated && !free ? " on" : ""}`} aria-label={`${PLAN_LABEL[k]} plan`}>
              <h3><PlanBadge plan={k} suffix={false} />{st.activated && !free && <span className="tiny t-credit" style={{ marginLeft: 8 }}>Active</span>}</h3>
              <p className="small muted" style={{ margin: 0 }}>{blurb[k]}</p>
              <ul>
                <li>{k === "bronze" ? "Standard prices" : k === "silver" ? "Lower prices than Bronze" : k === "gold" ? "Lower prices than Silver" : "Lowest prices"}</li>
                {free ? <li>No condition — recharge any amount (minimum ₹500) and ship</li> : <>
                  <li>First <b>{r.trialShipments}</b> {PLAN_LABEL[k]} shipments: recharge any amount (minimum ₹500) and ship</li>
                  <li>After that: every wallet recharge must be <b>{inr(r.minRechargePaise)}</b> or more</li>
                </>}
                <li>No plan fee — the recharge stays in your wallet for shipping</li>
              </ul>
              {!free && (
                <p className="small" style={{ margin: "8px 0 0" }}>
                  {st.activated ? <b className="t-credit">Active — ship as much as you like at {PLAN_LABEL[k]} prices.</b>
                    : st.trialLeft > 0 ? <><b>{st.trialLeft} of {r.trialShipments}</b> {PLAN_LABEL[k]} shipments left ({st.used} used).</>
                      : <b className="err">All {r.trialShipments} {PLAN_LABEL[k]} shipments used — recharge {inr(r.minRechargePaise)} or more to continue on {PLAN_LABEL[k]}. From now on each recharge must be {inr(r.minRechargePaise)} or more.</b>}
                </p>
              )}
              {!free && !st.activated && <Link className="btn btn-sm btn-orange mt8" href={rechargeHref(r.minRechargePaise)}>Recharge {inr(r.minRechargePaise)} to activate</Link>}
              <div className="row wrap mt8" style={{ gap: 6 }}>
                <Link className="btn btn-sm btn-outline" href={`/portal/tools/price-list/?plan=${k}`}>Rate chart</Link>
                <a className="btn btn-sm btn-outline" href={`/api/portal/rate-chart/?plan=${k}`} download><Download size={14} /> PDF</a>
              </div>
            </section>
          );
        })}
      </div>

      <section className="card" style={{ padding: 16 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Compare prices on each plan</h2>
        <PlanRateCompare current={book.defaultPlan} origin={wh?.pincode} />
      </section>
    </>
  );
}
