import Link from "next/link";
import { ArrowRight, Banknote, Check, Headset, MapPin, Package, PackageSearch, Store, Truck } from "lucide-react";
import { OPERATOR } from "@/lib/company";
import { SITE } from "@/lib/site";
import { accountHref, mapOpenUrl } from "@/lib/site-content";
import { breadcrumbs, ldJson, pageMeta } from "@/lib/seo";
import { getSiteContent } from "@/server/site/content";

export const dynamic = "force-dynamic";
export const metadata = pageMeta(
  "/courier-service-haridwar/",
  "Courier Service in Haridwar, Uttarakhand — Parcel, Cargo & COD | Vishwaship",
  "Send parcels and B2B cargo from Haridwar, SIDCUL, Roorkee, Rishikesh and Dehradun to anywhere in India. Compare courier rates, book prepaid or COD, doorstep pickup and live tracking. Head office in Bhadarabad, Haridwar.",
);

/** Places near the head office, with a sample PIN code so "Check rates" opens the calculator pre-filled. */
const AREAS: Array<{ name: string; pin: string; note: string }> = [
  { name: "Haridwar city", pin: "249401", note: "Har Ki Pauri, Upper Road, Shivalik Nagar and nearby" },
  { name: "Jwalapur", pin: "249407", note: "Markets and wholesale traders" },
  { name: "Kankhal", pin: "249408", note: "Homes, shops and ashram stores" },
  { name: "SIDCUL & BHEL Ranipur", pin: "249403", note: "Factories and units in the SIDCUL industrial area" },
  { name: "Bhadarabad / Bahadrabad", pin: "249402", note: "Where our head office is" },
  { name: "Roorkee", pin: "247667", note: "Roorkee town, Bhagwanpur and nearby industry" },
  { name: "Laksar", pin: "247663", note: "Laksar and the surrounding villages" },
  { name: "Rishikesh", pin: "249201", note: "Shops, yoga and Ayurveda brands, home sellers" },
  { name: "Dehradun", pin: "248001", note: "City sellers and businesses" },
];

const FAQ: Array<[string, string]> = [
  ["Which courier companies can I book from Haridwar?", "Vishwaship compares the courier and cargo partners that serve your pickup PIN code — for example Delhivery, Blue Dart, DTDC and Xpressbees, where they are available — and shows the final price of each before you book. Enter your PIN code in the rate calculator to see the exact list for your address."],
  ["Do you pick up parcels from my shop, home or factory in Haridwar?", "Yes, doorstep pickup is booked with the courier you choose from your saved pickup address. Pickup availability and timing depend on that courier's coverage of your PIN code; the booking screen shows only services that can pick up from you."],
  ["Can I send Cash on Delivery (COD) orders from Haridwar?", "Yes. COD is available on courier services that support it for the route. The COD amount collected from your buyer is paid back to you as per your account's COD payout terms."],
  ["Can I ship heavy cartons or B2B cargo from SIDCUL?", "Yes. Heavier shipments are matched to B2B cargo (surface) services, with multiple cartons per consignment, so factories and wholesalers in SIDCUL, Roorkee and Haridwar can book cargo from the same account."],
  ["How do I find the shipping charges from Haridwar?", "Open the shipping rate calculator, enter your Haridwar pickup PIN code, the delivery PIN code, the weight and box size, and compare the final rates of all available couriers. Creating an account is free."],
  ["Where is the Vishwaship office in Haridwar?", "Our head office is at House No. 15, Pink City & Green City, Bhadarabad / Ranipur Jhal, Haridwar, Uttarakhand 249402. Please call or WhatsApp before visiting so the right person is available."],
];

const SERVICES = [
  { icon: Package, t: "Parcel (B2C) courier", d: "Send parcels from Haridwar to customers anywhere in India — prepaid or Cash on Delivery — and compare courier prices before you book." },
  { icon: Truck, t: "B2B cargo", d: "Heavy cartons and multi-box consignments for factories, wholesalers and distributors in SIDCUL, Roorkee and Haridwar." },
  { icon: Banknote, t: "Cash on Delivery", d: "Offer COD to your buyers on services that support it; collected COD is paid back to you as per your COD payout terms." },
  { icon: MapPin, t: "Doorstep pickup", d: "Save your shop, home or warehouse as a pickup address and book pickups with the courier you choose." },
  { icon: PackageSearch, t: "Live tracking", d: "Track every shipment by AWB or LR number, with updates for you and your buyer." },
  { icon: Store, t: "Online store orders", d: "Connect Shopify, WooCommerce, Amazon or Flipkart and ship those orders from Haridwar in a few clicks." },
];

export default async function HaridwarPage() {
  const c = await getSiteContent();
  const signup = accountHref(c.links.signUp, "/signup/");
  const phone = c.footer.phone;
  const tel = phone.replace(/[^\d+]/g, "");
  const wa = SITE.whatsapp.replace(/\D/g, "");
  const faqLd = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson([breadcrumbs([{ name: "Courier Service in Haridwar", path: "/courier-service-haridwar/" }]), faqLd]) }} />
      <section className="pg-hero" aria-labelledby="hw-h">
        <div className="w-wrap">
          <nav aria-label="Breadcrumb" style={{ fontSize: "var(--t-s,13.5px)", marginBottom: 10, color: "var(--mut)" }}>
            <Link href="/">Home</Link> <span aria-hidden="true">›</span> <span aria-current="page">Courier Service in Haridwar</span>
          </nav>
          <span className="w-eyebrow">Haridwar · Uttarakhand</span>
          <h1 id="hw-h">Courier service in Haridwar, Uttarakhand</h1>
          <p className="w-lead">
            Vishwaship is run from our head office in Bhadarabad, Haridwar. Shops, online sellers, factories in SIDCUL and families in Haridwar,
            Roorkee, Rishikesh and Dehradun use one free account to compare courier rates, book parcels and B2B cargo (prepaid or COD),
            schedule doorstep pickup and track every shipment to anywhere in India.
          </p>
          <div className="w-btns">
            <Link className="w-btn pri" href="/shipping-rate-calculator/?o=249401">Check rates from Haridwar <ArrowRight size={18} aria-hidden="true" /></Link>
            <a className="w-btn sec" href={signup}>Create free account</a>
          </div>
        </div>
      </section>

      <section className="w-sec" aria-labelledby="hw-svc">
        <div className="w-wrap">
          <span className="w-eyebrow">What you can send</span>
          <h2 id="hw-svc" className="w-h2">Shipping services from Haridwar</h2>
          <div className="w-grid3">
            {SERVICES.map(({ icon: Icon, t, d }) => (
              <article key={t} className="w-card" style={{ padding: 22 }}>
                <Icon size={26} aria-hidden="true" style={{ color: "var(--o)" }} />
                <h3 className="w-h3" style={{ margin: "10px 0 6px" }}>{t}</h3>
                <p style={{ margin: 0, lineHeight: 1.6 }}>{d}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="w-sec alt" aria-labelledby="hw-areas">
        <div className="w-wrap">
          <span className="w-eyebrow">Areas</span>
          <h2 id="hw-areas" className="w-h2">Book pickups across Haridwar district and nearby</h2>
          <p className="w-lead">
            Pickup is done by the courier partner you choose, so availability depends on their coverage of your PIN code.
            Tap an area to open the rate calculator with a sample PIN code, then change it to your own.
          </p>
          <ul className="w-grid3" style={{ listStyle: "none", padding: 0 }}>
            {AREAS.map((a) => (
              <li key={a.name} className="w-card" style={{ padding: 18 }}>
                <b style={{ display: "block" }}>{a.name}</b>
                <span style={{ fontSize: "var(--t-s,14px)", color: "var(--mut)" }}>{a.note}</span>
                <Link className="more" href={`/shipping-rate-calculator/?o=${a.pin}`} style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 8 }} aria-label={`Check courier rates from ${a.name} (PIN ${a.pin})`}>
                  Rates from {a.pin} <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="w-sec" aria-labelledby="hw-how">
        <div className="w-wrap w-split" style={{ alignItems: "start" }}>
          <div>
            <span className="w-eyebrow">How it works</span>
            <h2 id="hw-how" className="w-h2">Send a parcel from Haridwar in 4 steps</h2>
            <ol style={{ paddingLeft: 20, lineHeight: 1.8, margin: "12px 0 0" }}>
              <li><Link href="/signup/">Create a free account</Link> and add your pickup address in Haridwar.</li>
              <li>Enter the delivery PIN code, weight and box size — <Link href="/shipping-rate-calculator/">compare courier rates</Link>.</li>
              <li>Choose prepaid or COD, book, and print the shipping label.</li>
              <li>The courier picks up from your door; <Link href="/track/">track the shipment</Link> by AWB.</li>
            </ol>
            <p style={{ marginTop: 16 }}>Selling online? <Link href="/connect-your-store/">Connect your store</Link> and your orders come in automatically.</p>
          </div>
          <div className="w-card" style={{ padding: 22 }}>
            <h2 className="w-h3" style={{ marginTop: 0 }}>Vishwaship Head Office, Haridwar</h2>
            <p style={{ margin: 0, lineHeight: 1.7 }}><b>{OPERATOR.name}</b><br />GSTIN: {OPERATOR.gstin}</p>
            <address style={{ fontStyle: "normal", lineHeight: 1.7 }}>
              {c.office.lines.map((l, i) => <span key={i} style={{ display: "block" }}>{l}</span>)}
            </address>
            {c.footer.hours && <p style={{ margin: "10px 0 0", color: "var(--mut)" }}>Support hours: {c.footer.hours}</p>}
            <ul style={{ listStyle: "none", padding: 0, margin: "14px 0 0", display: "grid", gap: 8 }}>
              {phone && <li><Check size={16} aria-hidden="true" /> Phone: <a href={`tel:${tel}`}>{phone}</a> · WhatsApp: <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer">{SITE.whatsapp}</a></li>}
              {c.footer.email && <li><Check size={16} aria-hidden="true" /> Email: <a href={`mailto:${c.footer.email}`}>{c.footer.email}</a></li>}
            </ul>
            <div className="w-btns">
              <a className="w-btn navy" href={mapOpenUrl(c.office)} target="_blank" rel="noopener noreferrer"><MapPin size={18} aria-hidden="true" />Open in Google Maps</a>
              {wa && <a className="w-btn ghost" href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer"><Headset size={18} aria-hidden="true" />WhatsApp us</a>}
            </div>
          </div>
        </div>
      </section>

      <section className="w-sec alt" aria-labelledby="hw-faq">
        <div className="w-wrap">
          <span className="w-eyebrow">Questions</span>
          <h2 id="hw-faq" className="w-h2">Courier from Haridwar — common questions</h2>
          <div style={{ display: "grid", gap: 10, maxWidth: 860, marginTop: 20 }}>
            {FAQ.map(([q, a]) => (
              <details key={q} className="w-card" style={{ padding: "14px 18px" }}>
                <summary style={{ cursor: "pointer", fontWeight: 700 }}>{q}</summary>
                <p style={{ margin: "10px 0 0", lineHeight: 1.6 }}>{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="w-sec tight">
        <div className="w-wrap">
          <div className="w-cta">
            <div><h2 className="w-h2" style={{ margin: 0 }}>Ship from Haridwar today</h2><p>Free account. Compare every available courier, pay only for what you ship.</p></div>
            <div className="w-btns" style={{ marginTop: 0 }}>
              <a className="w-btn pri" href={signup}>Sign up free</a>
              <Link className="w-btn sec" href="/customer-care/">Talk to support</Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
