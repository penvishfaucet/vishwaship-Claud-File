import Link from "next/link";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { Download } from "lucide-react";
import { portalContext } from "@/server/portal/context";
import { requireCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { choosePlan, planChoices, plansConfig, planStatus } from "@/server/plans";
import { PLAN_KEYS, PLAN_LABEL, isPlanKey } from "@/lib/plans";
import { PlanRateCompare } from "@/components/portal/PlanRateCompare";

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;
const rechargeHref = (paise: number) => `/portal/billing/passbook/?recharge=1&amount=${Math.ceil(paise / 100)}&next=plan`;

/** Customer: choose a plan and activate it (after agreeing to its conditions). */
async function activate(fd: FormData) {
  "use server";
  const s = await requireCustomer();
  const plan = String(fd.get("plan"));
  if (!isPlanKey(plan)) redirect("/portal/plan/");
  if (fd.get("agree") !== "on") redirect(`/portal/plan/?need=agree&p=${plan}#${plan}`);
  await choosePlan(s.orgId, plan, s.userId);
  redirect(`/portal/plan/?chosen=${plan}`);
}

/** My Plan: the customer's plan (Bronze / Silver / Gold), its conditions, choosing / activating one, and every plan's prices. */
export default async function MyPlanPage({ searchParams }: { searchParams: Promise<{ chosen?: string; need?: string; p?: string }> }) {
  const sp = await searchParams;
  const ctx = await portalContext();
  const [st, cfg, choices] = await Promise.all([planStatus(ctx.org.id), plansConfig(), planChoices(ctx.org.id)]);
  const db = await getDb();
  const [wh] = await db.select({ pincode: schema.warehouses.pincode }).from(schema.warehouses).where(and(eq(schema.warehouses.orgId, ctx.org.id), eq(schema.warehouses.active, true))).limit(1);
  const rules = cfg.value.rules;
  const blurb: Record<string, string> = {
    bronze: "Start shipping right away — every new account begins here.",
    silver: "Lower prices for regular shippers.",
    gold: "Our best prices on every courier.",
  };
  return (
    <>
      <div className="page-h">
        <div>
          <h1>My Plan</h1>
          <p className="small muted" style={{ margin: "4px 0 0" }}>You are on the <span className={`plan-badge plan-${st.plan}`}>{st.label}</span> plan. Choose a plan below and activate it — the conditions are shown on each plan.</p>
        </div>
        <div className="actions"><Link className="btn btn-orange" href={st.rule && !st.activated ? rechargeHref(st.rule.minRechargePaise) : "/portal/billing/passbook/?recharge=1"}>Recharge wallet</Link></div>
      </div>

      {isPlanKey(sp.chosen) && sp.chosen === st.plan && <p className="note small" role="status"><b>{PLAN_LABEL[st.plan as keyof typeof PLAN_LABEL]} plan selected.</b> {st.activated ? "It is active — your prices have changed." : st.canBook ? `You can ship ${st.trialLeft} trial shipment(s) now at ${st.label} prices. After that, one recharge of ${inr(st.rule!.minRechargePaise)} or more activates it.` : `Recharge ${inr(st.rule!.minRechargePaise)} or more in one go to activate it and ship.`}</p>}
      {sp.need === "agree" && <p className="small err" role="alert">Tick “I agree to these conditions” to activate the {isPlanKey(sp.p) ? PLAN_LABEL[sp.p] : ""} plan.</p>}

      {st.rule && (
        <section className={`card mb16 ${st.canBook ? "" : "note"}`} style={{ padding: 16 }}>
          {st.activated
            ? <p className="small" style={{ margin: 0 }}><b className="t-credit">Your {st.label} plan is active.</b> Ship as much as you like at {st.label} prices.</p>
            : st.canBook
              ? <p className="small" style={{ margin: 0 }}><b>{st.trialLeft} of {st.rule.trialShipments} trial shipments left</b> on your {st.label} plan — recharge any amount you like (even ₹500) and ship. To keep shipping after that, recharge your wallet with <b>{inr(st.rule.minRechargePaise)} or more in one recharge</b> — your plan is then active. <Link className="link-navy" href={rechargeHref(st.rule.minRechargePaise)}>Recharge {inr(st.rule.minRechargePaise)} now →</Link></p>
              : <p className="small" style={{ margin: 0 }}><b className="err">Your {st.rule.trialShipments} trial shipments are used.</b> Recharge your wallet with <b>{inr(st.rule.minRechargePaise)} or more in one recharge</b> to activate the {st.label} plan and book again. <Link className="link-navy" href={rechargeHref(st.rule.minRechargePaise)}>Recharge now →</Link></p>}
        </section>
      )}

      <div className="plan-cards mb16">
        {PLAN_KEYS.map((k) => {
          const c = choices[k];
          const mine = st.plan === k;
          return (
            <section key={k} id={k} className={`plan-card${mine ? " on" : ""}`} aria-label={`${PLAN_LABEL[k]} plan`}>
              <h3><span className={`plan-badge plan-${k}`}>{PLAN_LABEL[k]}</span>{mine && <span className="tiny muted" style={{ marginLeft: 8 }}>Your plan{st.activated ? " · active" : ""}</span>}</h3>
              <p className="small muted" style={{ margin: 0 }}>{blurb[k]}</p>
              <ul>
                <li>{k === "bronze" ? "Standard prices" : k === "silver" ? "Lower prices than Bronze" : "Lowest prices"}</li>
                <li>First <b>{rules[k].trialShipments}</b> shipments: recharge any amount (even ₹500) and ship</li>
                <li>After that: one wallet recharge of <b>{inr(rules[k].minRechargePaise)}</b> or more activates the plan</li>
                <li>No plan fee — the recharge stays in your wallet for shipping</li>
              </ul>
              {!mine && (
                <p className="tiny" style={{ margin: "8px 0 0" }}>
                  {c.activated ? <b className="t-credit">Your recharges already meet this plan — it is active as soon as you choose it.</b>
                    : c.trialLeft > 0 ? <>If you choose it now: <b>{c.trialLeft}</b> trial shipment(s), then a recharge of {inr(rules[k].minRechargePaise)}.</>
                      : <>Trial already used on this account — recharge {inr(rules[k].minRechargePaise)} or more after choosing it to ship.</>}
                </p>
              )}
              {!mine && (
                <form action={activate} className="col mt8" style={{ gap: 6 }}>
                  <input type="hidden" name="plan" value={k} />
                  <label className="check tiny" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                    <input type="checkbox" name="agree" required />
                    <span>I agree to these conditions: {rules[k].trialShipments} trial shipments, then one recharge of {inr(rules[k].minRechargePaise)} or more to keep shipping on {PLAN_LABEL[k]}.</span>
                  </label>
                  <button className="btn btn-sm btn-orange" style={{ alignSelf: "start" }}>Activate {PLAN_LABEL[k]} plan</button>
                </form>
              )}
              {mine && st.rule && !st.activated && <Link className="btn btn-sm btn-orange mt8" href={rechargeHref(st.rule.minRechargePaise)}>Recharge {inr(st.rule.minRechargePaise)} to activate</Link>}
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
        <PlanRateCompare current={st.plan} origin={wh?.pincode} />
      </section>
    </>
  );
}
