import { ArrowRight, BadgeIndianRupee, Clock3, Headset, MessageCircle, Search, Truck, UserPlus } from "lucide-react";
import { FranchiseRateChart } from "@/components/franchise-rates/FranchiseRateChart";
import { Reveal } from "@/components/franchise-rates/Reveal";
import { LandingCalculator } from "@/components/franchise-rates/LandingCalculator";
import { LandingFeatures } from "@/components/franchise-rates/LandingFeatures";
import { WhatsAppLead } from "@/components/franchise-rates/WhatsAppLead";
import { SITE } from "@/lib/site";
import { accountHref } from "@/lib/site-content";
import { LIVE_ORIGIN, LIVE_ROUTES, getLivePriceList } from "@/server/franchise-rates/live-list";
import { getFranchiseRateSettings } from "@/server/franchise-rates/settings";
import { getSiteContent } from "@/server/site/content";
import { type RateLink, linkMargin } from "@/server/franchise-rates/links";
import "@/styles/franchise.css";
import "@/styles/franchise-live.css";
import "@/styles/franchise-landing.css";

const TRUST = [
  { icon: Truck, label: "100+ courier partners" },
  { icon: BadgeIndianRupee, label: "COD paid twice a week" },
  { icon: Headset, label: "24x7 support · your own WhatsApp group" },
];

const STEPS = [
  { icon: Search, h: "Check rates", p: "Enter pickup & delivery pincode and weight." },
  { icon: MessageCircle, h: "WhatsApp our team", p: "Get your account set up in minutes." },
  { icon: Truck, h: "Start shipping", p: "Doorstep pickup across India, from day one." },
];

/**
 * Franchise Rate List = "Check Shipping Rates", the Meta-ads landing page (owner 2026-12-05): a 3-field calculator
 * (default margins, as booking; over 15 kg B2B), the feature tour, sign-up, and a WhatsApp button that saves a
 * CRM lead. With `link`, a personal copy for one firm: its name on the page, its own margin, and its zone price list.
 */
export async function FranchiseRatePage({ link }: { link?: RateLink | null }) {
  const c = await getSiteContent();
  const firm = link?.firm;
  // results are matched to logos by courier code, as on the website Rate Calculator
  const logos = Object.fromEntries(c.partners.items.filter((p) => p.logoUrl).map((p) => [p.id, p.logoUrl]));
  const waNumber = SITE.whatsapp.replace(/\D/g, "");
  const signUp = accountHref(c.links.signUp, "/signup/");
  const login = accountHref(c.links.customerLogin, "/login/");
  // a personal link keeps its zone-wise price list (the ads page does not show one)
  let priceList: React.ReactNode = null;
  if (link) {
    const s = await getFranchiseRateSettings();
    const margin = linkMargin(link, s.marginBps);
    const live = await getLivePriceList(!!link.shipora, margin == null || margin === s.marginBps ? undefined : margin);
    priceList = (
      <section className="w-sec fr-price-sec" id="price-list">
        <div className="w-wrap">
          <span className="w-eyebrow">Shipping price list</span>
          <h2 className="w-h2">Zone-wise shipping rates.</h2>
          <p style={{ margin: "0 0 18px" }}><a className="w-btn fr-btn-ghost" href={`/api/rate-list/pdf/?link=${encodeURIComponent(link.id)}`} download>Download rate list (PDF)</a></p>
          <FranchiseRateChart live={live} routes={LIVE_ROUTES} origin={LIVE_ORIGIN} card={s.card} marginBps={margin} />
        </div>
      </section>
    );
  }

  return (
    <div className="fr lp">
      <Reveal />
      <section className="lp-hero">
        <div className="fr-glow" aria-hidden="true" />
        <div className="lp-dots" aria-hidden="true" />
        <div className="w-wrap lp-hero-in">
          <div className="lp-copy">
            <span className="lp-eyebrow fr-up">{firm ? `Prepared exclusively for ${firm}` : "Shipping rates for manufacturers & sellers"}</span>
            <h1 className="lp-h1 fr-up" style={{ ["--i" as string]: 1 }}>
              {firm ? <>Your shipping rates,<br /><span>{firm}.</span></> : <>Check shipping rates<br /><span>in 10 seconds.</span></>}
            </h1>
            <p className="lp-lead fr-up" style={{ ["--i" as string]: 2 }}>100+ courier partners on one dashboard. Enter pincodes, boxes and sizes — see every courier’s price instantly.</p>
            <ul className="lp-trust fr-up" style={{ ["--i" as string]: 3 }}>
              {TRUST.map(({ icon: Icon, label }) => <li key={label}><Icon size={15} aria-hidden="true" /> {label}</li>)}
            </ul>
          </div>
          <div className="lp-card fr-up" style={{ ["--i" as string]: 2 }} id="calculator">
            <div className="lp-card-h"><b>Rate calculator</b><span><Clock3 size={13} aria-hidden="true" /> Live rates</span></div>
            {c.features.calculator
              ? <LandingCalculator link={link?.id} logos={logos} signUpHref={signUp} />
              : <p role="status" style={{ padding: 12 }}>{c.features.unavailableText}</p>}
          </div>
        </div>
      </section>

      <div className="w-wrap">
        <div className="lp-signup" data-reveal>
          <div><b>New to Vishwaship?</b><span>Free account · no monthly fee · ship your first order today.</span></div>
          <div className="lp-signup-btns">
            <a className="lp-btn pri" href={signUp}><UserPlus size={17} aria-hidden="true" /> Create free account</a>
            <a className="lp-btn line" href={login}>Login</a>
          </div>
        </div>
      </div>

      <section className="w-sec lp-steps-sec">
        <div className="w-wrap">
          <ol className="lp-steps">
            {STEPS.map(({ icon: Icon, h, p }, i) => (
              <li key={h} data-reveal style={{ ["--i" as string]: i }}>
                <span className="lp-step-n">{i + 1}</span>
                <span className="lp-step-ic"><Icon size={22} aria-hidden="true" /></span>
                <b>{h}</b><small>{p}</small>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="w-sec fr-feat-sec" id="features">
        <div className="w-wrap">
          <span className="w-eyebrow">Everything you get</span>
          <h2 className="w-h2">More than shipping. Built so nothing is hidden.</h2>
          <LandingFeatures />
        </div>
      </section>

      <div className="w-wrap">
        <div className="vs-cta fr-cta lp-final" data-reveal>
          <div style={{ position: "relative", zIndex: 1 }}>
            <span className="w-eyebrow">Start shipping today</span>
            <h2>Lower rates. Faster COD. Real support.</h2>
            <p>Create your free account or talk to our team on WhatsApp — we reply 24x7.</p>
          </div>
          <div className="lp-signup-btns" style={{ position: "relative", zIndex: 1 }}>
            <a className="lp-btn pri" href={signUp}>Create free account <ArrowRight size={17} aria-hidden="true" /></a>
            <a className="lp-btn ghost" href="#calculator">Check rates again</a>
          </div>
        </div>
      </div>

      {priceList}
      <WhatsAppLead waNumber={waNumber} />
    </div>
  );
}
