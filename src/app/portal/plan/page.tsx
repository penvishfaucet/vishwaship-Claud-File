import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { Download } from "lucide-react";
import { portalContext } from "@/server/portal/context";
import { getDb, schema } from "@/server/db/client";
import { plansConfig, planStatus } from "@/server/plans";
import { PLAN_KEYS, PLAN_LABEL } from "@/lib/plans";
import { PlanRateCompare } from "@/components/portal/PlanRateCompare";

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;

/** My Plan: the customer's plan (Bronze / Silver / Gold), its conditions, and every plan's prices to compare. */
export default async function MyPlanPage() {
  const ctx = await portalContext();
  const [st, cfg] = await Promise.all([planStatus(ctx.org.id), plansConfig()]);
  const db = await getDb();
  const [wh] = await db.select({ pincode: schema.warehouses.pincode }).from(schema.warehouses).where(and(eq(schema.warehouses.orgId, ctx.org.id), eq(schema.warehouses.active, true))).limit(1);
  const rules = cfg.value.rules;
  const blurb: Record<string, string> = {
    bronze: "Start shipping right away — every new account begins here.",
    silver: "Lower prices for regular shippers. Ask our team to move you up.",
    gold: "Our best prices on every courier. Ask our team to move you up.",
  };
  return (
    <>
      <div className="page-h">
        <div>
          <h1>My Plan</h1>
          <p className="small muted" style={{ margin: "4px 0 0" }}>You are on the <span className={`plan-badge plan-${st.plan}`}>{st.label}</span> plan.</p>
        </div>
        <div className="actions"><Link className="btn btn-orange" href="/portal/billing/passbook/?recharge=1">Recharge wallet</Link></div>
      </div>

      {st.rule && (
        <section className={`card mb16 ${st.canBook ? "" : "note"}`} style={{ padding: 16 }}>
          {st.activated
            ? <p className="small" style={{ margin: 0 }}><b className="t-credit">Your {st.label} plan is active.</b> Ship as much as you like at {st.label} prices.</p>
            : st.canBook
              ? <p className="small" style={{ margin: 0 }}><b>{st.trialLeft} of {st.rule.trialShipments} trial shipments left</b> on your {st.label} plan — recharge any amount you like (even ₹500) and ship. To keep shipping after that, recharge your wallet with <b>{inr(st.rule.minRechargePaise)} or more in one recharge</b> — your plan is then active.</p>
              : <p className="small" style={{ margin: 0 }}><b className="err">Your {st.rule.trialShipments} trial shipments are used.</b> Recharge your wallet with <b>{inr(st.rule.minRechargePaise)} or more in one recharge</b> to activate the {st.label} plan and book again. <Link className="link-navy" href="/portal/billing/passbook/?recharge=1">Recharge now →</Link></p>}
        </section>
      )}

      <div className="plan-cards mb16">
        {PLAN_KEYS.map((k) => (
          <section key={k} className={`plan-card${st.plan === k ? " on" : ""}`} aria-label={`${PLAN_LABEL[k]} plan`}>
            <h3><span className={`plan-badge plan-${k}`}>{PLAN_LABEL[k]}</span>{st.plan === k && <span className="tiny muted" style={{ marginLeft: 8 }}>Your plan</span>}</h3>
            <p className="small muted" style={{ margin: 0 }}>{blurb[k]}</p>
            <ul>
              <li>First <b>{rules[k].trialShipments}</b> shipments: recharge any amount (even ₹500) and ship — no minimum</li>
              <li>Then activate with one wallet recharge of <b>{inr(rules[k].minRechargePaise)}</b> or more</li>
              <li>No plan fee — the recharge stays in your wallet for shipping</li>
              <li>{k === "bronze" ? "Standard prices" : k === "silver" ? "Lower prices than Bronze" : "Lowest prices"}</li>
            </ul>
            <div className="row wrap mt8" style={{ gap: 6 }}>
              <Link className="btn btn-sm btn-outline" href={`/portal/tools/price-list/?plan=${k}`}>Rate chart</Link>
              <a className="btn btn-sm btn-outline" href={`/api/portal/rate-chart/?plan=${k}`} download><Download size={14} /> PDF</a>
              {st.plan !== k && k !== "bronze" && <Link className="btn btn-sm btn-navy" href={`/portal/support/new/?category=other&order=${encodeURIComponent(`Move me to the ${PLAN_LABEL[k]} plan`)}`}>Ask to upgrade</Link>}
            </div>
          </section>
        ))}
      </div>

      <section className="card" style={{ padding: 16 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Compare prices on each plan</h2>
        <PlanRateCompare current={st.plan} origin={wh?.pincode} />
      </section>
    </>
  );
}
