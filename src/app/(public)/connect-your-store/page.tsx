import Link from "next/link";
import { ChannelGuideView } from "@/components/guides/ChannelGuideView";
import { ChannelLogo } from "@/components/portal/ChannelLogo";
import { CHANNEL_GUIDES } from "@/lib/channel-guides";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta("/connect-your-store/", "Connect Shopify, WooCommerce, Amazon & Flipkart for Shipping — Vishwaship", "Step-by-step guides and video walkthroughs to connect Shopify, WooCommerce, CS-Cart, OpenCart, Amazon and Flipkart to Vishwaship and ship every order with the best courier.");

/** Public, shareable how-to page: every channel's steps + video, no login needed. */
export default function ConnectYourStore() {
  return (
    <>
      <section className="pg-hero" aria-labelledby="cys-h">
        <div className="w-wrap">
          <span className="w-eyebrow">Self-service setup</span>
          <h1 id="cys-h">Connect your store in a few minutes</h1>
          <p className="w-lead">Pick your platform, play the video or follow the numbered steps. No call with our team is needed — your orders start coming into Vishwaship as soon as you click Test &amp; connect.</p>
          <nav aria-label="Platforms" style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 18 }}>
            {CHANNEL_GUIDES.map((g) => (
              <a key={g.key} href={`#${g.key}`} style={{ background: "#fff", border: "1px solid var(--m-e3e8f2,#e3e8f2)", borderRadius: 12, padding: "10px 14px", display: "inline-flex", alignItems: "center" }}>
                <ChannelLogo k={g.key} size="sm" />
              </a>
            ))}
          </nav>
        </div>
      </section>
      {CHANNEL_GUIDES.map((g) => (
        <section key={g.key} id={g.key} className="w-sec" aria-labelledby={`${g.key}-h`} style={{ scrollMarginTop: 90 }}>
          <div className="w-wrap">
            <h2 id={`${g.key}-h`} className="w-h2" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <ChannelLogo k={g.key} size="sm" /> <span>How to connect {g.name}</span>
            </h2>
            <div style={{ marginTop: 16 }}><ChannelGuideView guide={g} /></div>
          </div>
        </section>
      ))}
      <section className="w-sec" aria-labelledby="cys-help">
        <div className="w-wrap">
          <h2 id="cys-help" className="w-h2">Ready?</h2>
          <p className="w-lead" style={{ marginTop: 8 }}>Log in and open <b>Integrations → Order Channels</b>. Stuck on a step? <Link href="/customer-care/" style={{ textDecoration: "underline" }}>Contact customer care</Link>.</p>
          <p style={{ marginTop: 14 }}><Link className="w-btn pri" href="/login/?next=%2Fportal%2Fintegrations%2F">Log in and connect</Link></p>
        </div>
      </section>
    </>
  );
}
