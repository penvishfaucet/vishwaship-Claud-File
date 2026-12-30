import { ArrowUp, BadgeIndianRupee, Clock3, Headset, Truck } from "lucide-react";
import { Reveal } from "@/components/franchise-rates/Reveal";
import { LandingCalculator } from "@/components/franchise-rates/LandingCalculator";
import { LandingFeatures } from "@/components/franchise-rates/LandingFeatures";
import { getSiteContent } from "@/server/site/content";
import { SIGNUP_PLAN_NAME, signupPlanLink } from "@/server/signup-plan";
import "@/styles/site-v2.css";
import "@/styles/site-v3.css";
import "@/styles/site-v4.css";
import "@/styles/site-v5.css";
import "@/styles/site-v6.css";
import "@/styles/site-v7.css";
import "@/styles/site-v8.css";
import "@/styles/franchise.css";
import "@/styles/franchise-live.css";
import "@/styles/franchise-landing.css";
import "@/styles/custom-rates.css";

const TRUST = [
  { icon: Truck, label: "20+ courier partners, 100+ services" },
  { icon: BadgeIndianRupee, label: "COD paid twice a week" },
  { icon: Headset, label: "24x7 support · your own WhatsApp group" },
];

/**
 * Below the sign-up form (owner 2026-12-14, for visitors coming from the /start ad form): the rate calculator at the
 * "Gold Plus" plan, then the features — own store first, WhatsApp security confirmation, WhatsApp updates, NDR calling —
 * and the rest as on the customised rate list page.
 */
export async function SignupExtras() {
  let c: Awaited<ReturnType<typeof getSiteContent>> | null = null, gold: Awaited<ReturnType<typeof signupPlanLink>> = null;
  try { [c, gold] = await Promise.all([getSiteContent(), signupPlanLink()]); } catch (e) { console.error("[signup-extras]", (e as Error).message); }
  const logos = c ? Object.fromEntries(c.partners.items.filter((p) => p.logoUrl).map((p) => [p.id, p.logoUrl])) : {};
  const calcOn = c ? c.features.calculator : true;
  const planName = gold?.listName ?? SIGNUP_PLAN_NAME;
  return (
    // the public site's wrapper classes, so the rate-list page styles apply as they do there
    <div className="vs wv v4 v5 v6 v7 v8"><div className="fr lp cr">
      <Reveal />
      <section className="cr-sec" id="calculator">
        <div className="w-wrap">
          <div className="cr-calc-wrap" data-reveal>
            <div className="lp-dots" aria-hidden="true" />
            <span className="lp-eyebrow">{gold ? `${planName} plan activated` : "Rate calculator"}</span>
            <h2>Check your rates before you sign up</h2>
            <p>Any pickup and delivery PIN code, any number of boxes and sizes — your price from every courier{gold ? <> at our <b>{planName}</b> plan</> : ""}. Prices include GST.</p>
            <ul className="lp-trust" style={{ justifyContent: "center", margin: "16px 0" }}>
              {TRUST.map(({ icon: Icon, label }) => <li key={label}><Icon size={15} aria-hidden="true" /> {label}</li>)}
            </ul>
            <div className="lp-card cr-calc">
              <div className="lp-card-h"><b>Rate calculator{gold ? ` · ${planName} plan` : ""}</b><span><Clock3 size={13} aria-hidden="true" /> Live rates</span></div>
              {calcOn
                ? <LandingCalculator plan={gold ? "signup" : undefined} logos={logos} signUpHref="#top" />
                : <p role="status" style={{ padding: 12 }}>{c?.features.unavailableText}</p>}
            </div>
          </div>
        </div>
      </section>

      <section className="w-sec fr-feat-sec" id="features">
        <div className="w-wrap">
          <span className="w-eyebrow">Everything you get</span>
          <h2 className="w-h2">More than shipping. Built so nothing is hidden.</h2>
          <LandingFeatures storeFirst />
        </div>
      </section>

      <div className="w-wrap" style={{ textAlign: "center", padding: "8px 0 48px" }}>
        <a className="lp-btn pri" href="#top"><ArrowUp size={16} aria-hidden="true" /> Create your free account</a>
      </div>
    </div></div>
  );
}
