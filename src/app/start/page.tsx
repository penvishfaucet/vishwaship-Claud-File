import { CookieConsent } from "@/components/site/CookieConsent";
import { WhatsAppLeadForm } from "@/components/lead-start/WhatsAppLeadForm";
import { activeService } from "@/server/integrations/services";
import "@/styles/lead-start.css";

export const dynamic = "force-dynamic";

// the bike rides between the trucks, so the lane reads as a busy road
const FLEET: Array<{ id: string; bike?: boolean }> = [
  { id: "delhivery" }, { id: "xpressbees" }, { id: "shadowfax", bike: true }, { id: "dtdc" }, { id: "blue-dart" },
  { id: "ekart" }, { id: "amazon-shipping" }, { id: "india-post" },
];

// The page Meta ads open: name + number → CRM lead → the owner's WhatsApp (owner 2026-12-31; before: 4 questions, then
// sign-up. The team opens accounts itself now). No site menu, nothing to wander off to. Hidden from search.
export const metadata = {
  title: "Shipping rates on WhatsApp — Vishwaship",
  description: "Share your name and number, and get your shipping rates from the Vishwaship team on WhatsApp.",
  robots: { index: false, follow: false },
};

export default async function StartPage() {
  let pixelId: string | null = null;
  try {
    pixelId = (await activeService("meta_pixel"))?.pixelId ?? null;
  } catch (e) {
    console.error("[start] pixel unavailable:", (e as Error).message);
  }
  return (
    <main className="ls">
      <div className="ls-wrap">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <div className="ls-logo"><img src="/brand/vishwaship-logo-on-dark.png" alt="Vishwaship" width={190} height={62} /></div>
        <div className="ls-head">
          <h1><span>Apne <b>shipping rates</b></span> <span>WhatsApp par paaiye</span></h1>
          <p>Naam aur number bhariye, WhatsApp khul jayega.</p>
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
        <WhatsAppLeadForm page="start" />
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
