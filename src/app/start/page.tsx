import { CookieConsent } from "@/components/site/CookieConsent";
import { LeadStartForm } from "@/components/lead-start/LeadStartForm";
import { DEFAULTS } from "@/lib/site-content";
import { activeService } from "@/server/integrations/services";
import { getSiteContent } from "@/server/site/content";
import "@/styles/lead-start.css";

export const dynamic = "force-dynamic";

// the bike rides between the trucks, so the lane reads as a busy road
const FLEET: Array<{ id: string; bike?: boolean }> = [
  { id: "delhivery" }, { id: "xpressbees" }, { id: "shadowfax", bike: true }, { id: "dtdc" }, { id: "blue-dart" },
  { id: "ekart" }, { id: "amazon-shipping" }, { id: "india-post" },
];

// The short form Meta ads open (owner 2026-12-10): no site menu, nothing to wander off to. Hidden from search.
export const metadata = {
  title: "Get your shipping rates — Vishwaship",
  description: "Answer 4 quick questions and get your shipping rates on WhatsApp. 20+ courier partners, COD payout twice a week.",
  robots: { index: false, follow: false },
};

export default async function StartPage() {
  let phone = DEFAULTS.footer.phone, pixelId: string | null = null;
  try {
    phone = (await getSiteContent()).footer.phone || phone;
    pixelId = (await activeService("meta_pixel"))?.pixelId ?? null;
  } catch (e) {
    console.error("[start] content unavailable, using defaults:", (e as Error).message);
  }
  const waNumber = phone.replace(/\D/g, "").replace(/^(\d{10})$/, "91$1");
  return (
    <main className="ls">
      <div className="ls-wrap">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <div className="ls-logo"><img src="/brand/vishwaship-logo-on-dark.png" alt="Vishwaship" width={190} height={62} /></div>
        <div className="ls-head">
          <h1><span>Get your <b>shipping rates</b></span> <span>on WhatsApp</span></h1>
          <p>Takes 30 seconds - a few taps and WhatsApp opens with our team.</p>
        </div>
        {/* partner trucks drive across, one after another (decorative) */}
        <div className="ls-lane" aria-hidden="true">
          {FLEET.map((t, i) => (
            <div className={t.bike ? "ls-truck ls-bike" : "ls-truck"} key={t.id} style={{ animationDelay: `${i * 2.6}s` }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <span className="box"><img src={`/couriers/${t.id}.webp`} alt="" loading="eager" /></span>
              {t.bike ? (
                <>
                  <span className="seat" /><span className="rider"><i /></span><span className="bar" />
                  <span className="wh a" /><span className="wh c" />
                </>
              ) : (
                <>
                  <span className="cab"><i /></span>
                  <span className="wh a" /><span className="wh b" /><span className="wh c" />
                </>
              )}
            </div>
          ))}
        </div>
        <LeadStartForm waNumber={waNumber} />
        <ul className="ls-trust">
          <li>20+ courier partners</li>
          <li>COD payout twice a week</li>
          <li>Live tracking</li>
        </ul>
        <p className="ls-foot"><a href="/privacy/">Privacy policy</a> · <a href="/">vishwaship.com</a></p>
      </div>
      <CookieConsent gaId={null} pixelId={pixelId} />
    </main>
  );
}
