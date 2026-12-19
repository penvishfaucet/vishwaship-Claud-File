import { CookieConsent } from "@/components/site/CookieConsent";
import { LeadStartForm } from "@/components/lead-start/LeadStartForm";
import { activeService } from "@/server/integrations/services";
import "@/styles/lead-start.css";

export const dynamic = "force-dynamic";

// The B2B cargo ad opens this page (owner 2026-12-19): lead to CRM, chat on the owner's WhatsApp. Hidden from search.
export const metadata = {
  title: "B2B cargo rates on WhatsApp — Vishwaship",
  description: "Share your name and number, and get B2B cargo rates from the Vishwaship team on WhatsApp.",
  robots: { index: false, follow: false },
};

export default async function B2bWhatsAppPage() {
  let pixelId: string | null = null;
  try { pixelId = (await activeService("meta_pixel"))?.pixelId ?? null; }
  catch (e) { console.error("[b2b-whatsapp] pixel unavailable:", (e as Error).message); }
  return (
    <main className="ls">
      <div className="ls-wrap">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <div className="ls-logo"><img src="/brand/vishwaship-logo-on-dark.png" alt="Vishwaship" width={190} height={62} /></div>
        <div className="ls-head">
          <h1><span>B2B cargo <b>₹8/kg* se shuru</b></span> <span>Seedha WhatsApp par baat kijiye</span></h1>
          <p>Chhota sa form bhariye, aapki details ke saath WhatsApp khul jayega.</p>
        </div>
        <LeadStartForm whatsapp />
        <ul className="ls-trust">
          <li>20+ courier partners</li>
          <li>Door-to-door pickup</li>
          <li>POD after delivery</li>
        </ul>
        <p className="ls-foot">*GST extra. Rate depends on route, weight and courier.</p>
        <p className="ls-foot"><a href="/privacy/">Privacy policy</a> · <a href="/">vishwaship.com</a></p>
      </div>
      <CookieConsent gaId={null} pixelId={pixelId} />
    </main>
  );
}
