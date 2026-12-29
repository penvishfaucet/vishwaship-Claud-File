import { RateCalcV3 } from "@/components/site/RateCalcV3";
import { CookieConsent } from "@/components/site/CookieConsent";
import { SHARE_IMAGE } from "@/lib/seo";
import { activeService } from "@/server/integrations/services";
import { comparedPlans } from "@/server/pricing/plan-compare";
import { getSiteContent } from "@/server/site/content";
import "@/styles/site-v2.css";
import "@/styles/site-v3.css";
import "@/styles/plan-calculator.css";

export const dynamic = "force-dynamic";

const TITLE = "Rate Calculator | Vishwaship";
const ABOUT = "Check live courier rates for your parcel on the Gold, Gold Plus and Smart Saver plans, including GST.";
// The link our team sends on WhatsApp (owner 2026-12-29). Kept out of search: the plan prices are for people we send it to.
export const metadata = {
  title: TITLE, description: ABOUT, robots: { index: false, follow: false },
  openGraph: { title: TITLE, description: ABOUT, images: [SHARE_IMAGE] },
};

const TEXT = "Hello Vishwaship team, I checked the rate calculator and want to know more about the plans.";
const WHATSAPP = `https://wa.me/919997404427?text=${encodeURIComponent(TEXT)}`;
const names = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l[0] ?? "");

export default async function PlanCalculatorPage() {
  const [c, plans, pixel] = await Promise.all([getSiteContent(), comparedPlans().catch(() => []), activeService("meta_pixel").catch(() => null)]);
  const logos = Object.fromEntries(c.partners.items.filter((p) => p.logoUrl).map((p) => [p.id, p.logoUrl]));
  const list = plans.map((p) => p.name);
  return (
    <div className="vs wv plan-calc">
      <main className="w-wrap">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <a className="pcx-logo" href="/"><img src="/brand/vishwaship-logo-transparent.png" alt="Vishwaship" /></a>
        <header className="pcx-head">
          <h1>Rate Calculator</h1>
          <p>{list.length > 1 ? `Every courier's price on our ${names(list)} plans, side by side. All prices include GST.` : "Live courier prices for your parcel, including GST."}</p>
        </header>
        {c.features.calculator && plans.length > 0
          ? <RateCalcV3 logos={logos} endpoint="/api/public/plan-rates/" storeKey="vs-plan-calc" registerHref="/signup/"
              fine={`Live prices, checked again when you book.${list.length > 1 ? ` New accounts start on the ${list[0]} plan. To use ${names(list.slice(1)).replace(" and ", " or ")}, ask our team to activate it on your account.` : ""}`} />
          : <p className="rc-panel" role="status">{c.features.unavailableText}</p>}
        <section className="pcx-cta">
          <div><b>Ready to ship?</b><span>Create your free account, or ask our team which plan suits you.</span></div>
          <a className="w-btn pri" href="/signup/">Register free</a>
          <a className="w-btn ghost" href={WHATSAPP} target="_blank" rel="noopener noreferrer">Chat on WhatsApp</a>
        </section>
      </main>
      <CookieConsent gaId={null} pixelId={pixel?.pixelId ?? null} />
    </div>
  );
}
