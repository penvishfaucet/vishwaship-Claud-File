import { headers } from "next/headers";
import { ArrowRight, BadgeIndianRupee, Calculator, Clock3, Download, Headset, LogIn, MapPinned, Truck } from "lucide-react";
import { Reveal } from "@/components/franchise-rates/Reveal";
import { LandingCalculator } from "@/components/franchise-rates/LandingCalculator";
import { LandingFeatures } from "@/components/franchise-rates/LandingFeatures";
import { WhatsAppLead } from "@/components/franchise-rates/WhatsAppLead";
import { ZoneSearch } from "@/components/ZoneSearch";
import { accountHref } from "@/lib/site-content";
import { formatINR } from "@/lib/money";
import { ZONE_LABELS, type Zone } from "@/lib/rate-chart";
import type { CustomerRateLink } from "@/server/customer-rate-links";
import { type ModeRates, type RatePlan, linkPricing, linkRateView } from "@/server/customer-rate-view";
import { getSiteContent } from "@/server/site/content";
import { ipFromHeaders, rateLimit } from "@/server/security/rate-limit";
import { readCityZones, zoneCheck } from "@/server/zone-check";
import "@/styles/franchise.css";
import "@/styles/franchise-live.css";
import "@/styles/franchise-landing.css";
import "@/styles/custom-rates.css";

const PLAN_NAME: Record<RatePlan, string> = { zone: "Zone-wise rates", flat: "Flat rate - all India", net: "Forward + RTO net rate" };
const TRUST = [
  { icon: Truck, label: "100+ courier partners" },
  { icon: BadgeIndianRupee, label: "COD paid twice a week" },
  { icon: Headset, label: "24x7 support · your own WhatsApp group" },
];
const rs = (p: number) => formatINR(p).replace(/\.00$/, "");
const kg = (g: number) => (g < 1000 ? `${g} g` : `${g / 1000} kg`);
const zLabel = (z: string) => ZONE_LABELS[z as Zone] ?? z;

/** One rate table: every courier (its lowest price), every weight, one column per zone — or one "All India" column. */
function RateTable({ m, pick, title, note, tone, allIndia, withCod }: {
  m: ModeRates; pick: (r: ModeRates["rows"][number]) => Record<string, Record<number, number>> | Record<number, number>;
  title: string; note: string; tone?: "orange" | "purple" | "teal"; allIndia?: boolean; withCod?: boolean;
}) {
  let n = 0;
  return (
    <div className="cr-card" data-reveal>
      <div className={`cr-card-h ${tone ?? ""}`}>
        <div><h3>{title}</h3><small>{note}</small></div>
        <span className="cr-live"><i /> LIVE · {new Date(m.updatedAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })}</span>
      </div>
      <div className="tbl-wrap"><table className="cr-tbl">
        <thead><tr><th>Courier</th><th>Weight up to</th>
          {allIndia ? <th>All India<small>every zone</small></th> : m.zones.map((z) => <th key={z.zone}>Zone {z.zone}<small>{zLabel(z.zone)}</small></th>)}
          {withCod && <th>COD charge</th>}</tr></thead>
        <tbody>{m.rows.flatMap((r) => m.slabs.map((g, i) => {
          const v = pick(r);
          const cells = allIndia ? [(v as Record<number, number>)[g]] : m.zones.map((z) => (v as Record<string, Record<number, number>>)[z.zone]?.[g]);
          if (cells.every((c) => c == null)) return [];
          return [(
            <tr key={`${r.carrierName}-${g}`} className={i === 0 ? "cr-first" : undefined} style={{ ["--r" as string]: n++ }}>
              <td className="cr-c">{i === 0 ? r.carrierName : ""}</td>
              <td>{kg(g)}</td>
              {cells.map((c, j) => <td key={j}>{c != null ? <b>{rs(c)}</b> : <span className="muted">—</span>}</td>)}
              {withCod && <td>{i === 0 ? r.cod ?? "—" : ""}</td>}
            </tr>
          )];
        }))}</tbody>
      </table></div>
    </div>
  );
}

/**
 * Customised rate list page (owner 2026-12-08), made for one customer account from Admin → Franchise Rate List:
 * "Customised rates for <brand>", the rates activated on that account (zone-wise, Flat or Forward + RTO — the same
 * prices as its booking and Rate Calculator), the calculator, Zone Search + Zone Matrix, and the features tour.
 */
export async function CustomRatePage({ link, sp }: { link: CustomerRateLink; sp: { mode?: string; origin?: string; dest?: string } }) {
  const [c, view] = await Promise.all([getSiteContent(), linkRateView(link)]);
  const logos = Object.fromEntries(c.partners.items.filter((p) => p.logoUrl).map((p) => [p.id, p.logoUrl]));
  const waNumber = c.footer.phone.replace(/\D/g, "").replace(/^(\d{10})$/, "91$1");
  const login = accountHref(c.links.customerLogin, "/login/");
  const signUp = accountHref(c.links.signUp, "/signup/");
  const b2c = view.b2c;
  const origin = b2c?.origin ?? link.origin ?? "";
  const prospect = !link.orgId; // a link with no account yet (owner 2026-12-08)
  const startHref = prospect ? signUp : login;

  // Zone Search at this account's prices (rate-limited per visitor)
  const zMode = sp.mode === "B2B" ? "B2B" : "B2C";
  const zOrigin = (sp.origin ?? origin).trim();
  const zDest = (sp.dest ?? "").trim();
  let zResult = null;
  if (zOrigin && zDest) {
    const rl = await rateLimit(`czone:${ipFromHeaders(await headers())}`, 10, 60);
    zResult = rl.ok ? await zoneCheck(zMode, zOrigin, zDest, link.orgId ?? null, undefined, prospect ? await linkPricing(link) : undefined) : { error: "Too many searches. Please wait a minute and try again." };
  }
  const cities = /^[1-9]\d{5}$/.test(zOrigin) ? await readCityZones(zMode, zOrigin) : null;

  const plans: RatePlan[] = ["zone", "flat", "net"];
  // the price list activated on the link (Gold, Enterprise…), shown with their name; the default list shows none
  const tier = link.listId ? `${(await (await import("@/server/pricing/price-lists")).priceLists()).find((x) => x.id === link.listId)?.name ?? link.listName} plan` : null;
  return (
    <div className="fr lp cr">
      <Reveal />
      <section className="lp-hero">
        <div className="fr-glow" aria-hidden="true" />
        <div className="lp-dots" aria-hidden="true" />
        <div className="w-wrap lp-hero-in">
          <div className="lp-copy">
            <span className="lp-eyebrow fr-up">{tier ? `${tier} · ` : ""}Customised rates for this brand</span>
            <h1 className="lp-h1 fr-up" style={{ ["--i" as string]: 1 }}>Customised rates for<br /><span>{link.brand}.</span></h1>
            <p className="lp-lead fr-up" style={{ ["--i" as string]: 2 }}>
              {prospect ? "Your own shipping rates on Vishwaship, made for you." : "Your own shipping rates on Vishwaship — the exact prices your account books at."} Check any route below, see your zone for every PIN code, and start shipping.
            </p>
            <div className="cr-plans fr-up" style={{ ["--i" as string]: 3 }}>
              {plans.map((p) => <span key={p} className={`cr-plan ${view.plan === p ? "on" : ""}`}>{view.plan === p ? (prospect ? "Your rates: " : "Your plan: ") : ""}{PLAN_NAME[p]}</span>)}
            </div>
            <ul className="lp-trust fr-up" style={{ ["--i" as string]: 4 }}>
              {TRUST.map(({ icon: Icon, label }) => <li key={label}><Icon size={15} aria-hidden="true" /> {label}</li>)}
            </ul>
            <div className="lp-signup-btns fr-up" style={{ ["--i" as string]: 5, marginTop: 18 }}>
              <a className="lp-btn pri" href="#calculator"><Calculator size={16} aria-hidden="true" /> Rate calculator <ArrowRight size={17} aria-hidden="true" /></a>
              <a className="lp-btn line" href="#rates">See your rate list</a>
            </div>
          </div>
          <div className="lp-card fr-up" style={{ ["--i" as string]: 2 }}>
            <div className="lp-card-h"><b>{link.brand}{tier ? ` · ${tier}` : ""}</b><span><Clock3 size={13} aria-hidden="true" /> Live rates</span></div>
            <ul className="cr-note" style={{ paddingLeft: 18, margin: 0 }}>
              {tier && <li>Plan activated for you: <b>{tier}</b>.</li>}
              <li><b>{PLAN_NAME[view.plan]}</b> {view.plan === "net" ? "— returns included, no RTO bills." : view.plan === "flat" ? "— one price for every zone in India." : "— a price for every zone, A to E."}</li>
              {origin && <li>Pickup PIN <b>{origin}</b> (your main warehouse).</li>}
              <li>{prospect ? "Prices include GST. Sign up and book at these rates." : "Prices include GST and match your account at booking."}</li>
              <li>Zone search and zone matrix for any PIN code.</li>
            </ul>
            <div className="cr-actions">
              <a className="w-btn fr-btn-ghost" href={`/api/rate-list/custom-pdf/?c=${encodeURIComponent(link.id)}`} download><Download size={15} aria-hidden="true" /> Download rate list (PDF)</a>
            </div>
          </div>
        </div>
      </section>

      <section className="cr-sec" id="calculator">
        <div className="w-wrap">
          <div className="cr-calc-wrap" data-reveal>
            <div className="lp-dots" aria-hidden="true" />
            <span className="lp-eyebrow">Rate calculator</span>
            <h2>Check your rates with the rate calculator</h2>
            <p>Any pickup and delivery PIN code, any number of boxes and sizes — your own price from every courier.</p>
            <div className="lp-card cr-calc">
              <div className="lp-card-h"><b>Rate calculator</b><span><Clock3 size={13} aria-hidden="true" /> Live rates</span></div>
              {c.features.calculator
                ? <LandingCalculator custom={link.id} defaultOrigin={origin} logos={logos} signUpHref={startHref} />
                : <p role="status" style={{ padding: 12 }}>{c.features.unavailableText}</p>}
            </div>
          </div>
        </div>
      </section>

      <section className="cr-sec alt" id="rates">
        <div className="w-wrap">
          <span className="w-eyebrow" data-reveal>Your rates</span>
          <h2 className="w-h2" data-reveal>{PLAN_NAME[view.plan]} for {link.brand}{tier ? ` — ${tier}` : ""}</h2>
          {b2c && (
            <div className="cr-zchips" data-reveal>
              {b2c.zones.map((z, i) => <div className="cr-zchip" key={z.zone} style={{ ["--i" as string]: i }}><span>{z.zone}</span><b>{zLabel(z.zone)}</b><small>Zone {z.zone} from {b2c.origin}</small></div>)}
            </div>
          )}
          {!b2c ? (
            <div className="cr-wait" role="status"><i aria-hidden="true" /> Your rates are being prepared from live courier prices — refresh this page in a minute.</div>
          ) : (
            <>
              {view.plan === "flat" && <RateTable m={b2c} pick={(r) => r.flat} title="B2C · Flat rate (All India)" note="One price for every zone, prepaid, incl. GST" tone="teal" allIndia withCod />}
              {view.plan === "net" && <RateTable m={b2c} pick={(r) => r.net} title="B2C · Forward + RTO net rate" note="One price per parcel — returns included, no RTO bills" tone="purple" withCod />}
              <RateTable m={b2c} pick={(r) => r.fwd} title={view.plan === "zone" ? "B2C · Forward charges" : "B2C · Zone-wise forward charges"} note={view.plan === "zone" ? "Delivery to the buyer, prepaid, incl. GST" : "For reference: the zone price before the plan"} withCod={view.plan === "zone"} />
              {view.plan !== "net" && <RateTable m={b2c} pick={(r) => r.rto} title="B2C · RTO (return) charges" note="Only when a delivery fails and the parcel returns to you" tone="orange" />}
              {view.b2b && view.b2b.rows.length > 0 && <RateTable m={view.b2b} pick={(r) => r.fwd} title="B2B · Forward charges (cargo)" note="Cartons and heavy shipments, prepaid, incl. GST" withCod />}
              <p className="cr-note" data-reveal>Each courier shows its lowest price for the weight shown (the higher of actual and volumetric weight; L x B x H in cm / 5000). COD charge: the fixed amount or the % of the COD value, whichever is higher, before GST. Surcharges such as ODA are added at booking when they apply. Prices follow live courier rates; your account always books at the latest price, shown before you pay.</p>
            </>
          )}
        </div>
      </section>

      <section className="cr-sec cr-zone-wrap" id="zones">
        <div className="w-wrap">
          <span className="w-eyebrow" data-reveal><MapPinned size={13} aria-hidden="true" /> Zone search &amp; zone matrix</span>
          <h2 className="w-h2" data-reveal>Which zone is a PIN code in?</h2>
          <div data-reveal>
            <ZoneSearch mode={zMode} origin={zOrigin} dest={zDest} result={zResult} cities={cities} action="#zones" />
          </div>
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
            <span className="w-eyebrow">Ready to ship, {link.brand}?</span>
            <h2>{prospect ? "Sign up and ship at these rates." : "Your rates are live on your account."}</h2>
            <p>{prospect ? "Create your free account in minutes, or talk to our team on WhatsApp — we reply 24x7." : "Log in to book at these prices, or talk to our team on WhatsApp — we reply 24x7."}</p>
          </div>
          <div className="lp-signup-btns" style={{ position: "relative", zIndex: 1 }}>
            <a className="lp-btn pri" href={startHref}><LogIn size={17} aria-hidden="true" /> {prospect ? "Sign up free" : "Login to book"}</a>
            <a className="lp-btn ghost" href="#calculator">Check rates again</a>
          </div>
        </div>
      </div>
      <WhatsAppLead waNumber={waNumber} />
    </div>
  );
}
