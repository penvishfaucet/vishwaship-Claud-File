import { Award, Bell, Bot, CheckCheck, LayoutDashboard, MessageCircle, Package, Scale, Store, Ticket } from "lucide-react";
import { CARRIERS } from "@/lib/site";
import { BrandSiteDemo, CodConfirmDemo, NdrAiDemo } from "./FeatureShowcase";

/* WhatsApp NDR: a failed delivery → the buyer picks a new slot on WhatsApp. */
function WaNdrDemo() {
  return (
    <div className="fr-phone" aria-hidden="true">
      <div className="fr-notch" />
      <div className="wa-top">
        <span className="wa-av"><img src="/brand/logo-icon.png" alt="" /></span>
        <div><b>Vishwaship <CheckCheck size={12} className="wa-tick" /></b><small>Business account</small></div>
      </div>
      <div className="wa-body">
        <div className="wa-day">TODAY</div>
        <div className="wa-in cod-a1">
          <b>Delivery attempt failed 🚚</b>
          <p>Hi Amit, we could not deliver your order <b>#YB20877</b> today. When should we try again?</p>
          <span className="wa-time">18:05</span>
        </div>
        <div className="wa-btns cod-a1">
          <span className="wa-btn cod-yes">📅 Tomorrow</span>
          <span className="wa-btn">📍 Change address</span>
        </div>
        <div className="wa-out cod-a2">📅 Tomorrow<span className="wa-time">18:06 <CheckCheck size={12} /></span></div>
        <div className="wa-in cod-a3"><p>Done ✅ Re-attempt booked for tomorrow. Your parcel is on its way!</p><span className="wa-time">18:06</span></div>
      </div>
      <div className="wa-input"><span>Message</span></div>
    </div>
  );
}

/* WhatsApp updates: the buyer hears from your brand at every step — shipped, out for delivery, delivered. */
function WaUpdatesDemo() {
  return (
    <div className="fr-phone" aria-hidden="true">
      <div className="fr-notch" />
      <div className="wa-top">
        <span className="wa-av"><img src="/brand/logo-icon.png" alt="" /></span>
        <div><b>Your Brand <CheckCheck size={12} className="wa-tick" /></b><small>Business account</small></div>
      </div>
      <div className="wa-body">
        <div className="wa-day">TODAY</div>
        <div className="wa-in cod-a1"><b>Order shipped 📦</b><p>Hi Priya, your order <b>#YB20911</b> is on its way. Track it: vishwaship.in/track</p><span className="wa-time">10:12</span></div>
        <div className="wa-in cod-a2"><b>Out for delivery 🚚</b><p>Your parcel arrives today. Please keep your phone handy.</p><span className="wa-time">09:40</span></div>
        <div className="wa-in cod-a3"><b>Delivered ✅</b><p>Your order was delivered. Thank you for shopping with us!</p><span className="wa-time">14:05</span></div>
      </div>
      <div className="wa-input"><span>Message</span></div>
    </div>
  );
}

/* Small animated tiles for the four "trust" features. */
function DashTile() {
  return (
    <div className="lf-viz dash" aria-hidden="true">
      <div className="lf-kpis"><span><small>Shipments</small><b>1,284</b></span><span><small>COD due</small><b>₹2.4L</b></span><span><small>RTO</small><b>3.1%</b></span></div>
      <div className="lf-bars">{[42, 64, 50, 78, 60, 88, 72].map((h, i) => <i key={i} style={{ ["--h" as string]: `${h}%`, ["--i" as string]: i }} />)}</div>
    </div>
  );
}
function WeightTile() {
  return (
    <div className="lf-viz wt" aria-hidden="true">
      <div className="lf-wrow"><span>Your weight</span><b>0.50 kg</b></div>
      <div className="lf-wrow alert"><span>Courier says</span><b>1.00 kg</b></div>
      <div className="lf-wlive"><span className="lf-dot" /> Shown live · with photos · dispute in 1 tap</div>
    </div>
  );
}
function TicketTile() {
  return (
    <div className="lf-viz tk" aria-hidden="true">
      <div className="lf-tk t1"><Ticket size={14} /> AWB 14829301 · Delayed <em>Auto-raised</em></div>
      <div className="lf-tk t2"><Ticket size={14} /> AWB 14829455 · Pickup missed <em>Escalated</em></div>
      <div className="lf-tk t3"><CheckCheck size={14} /> AWB 14829012 · Resolved <em className="ok">Closed</em></div>
    </div>
  );
}
function BestTile() {
  return (
    <div className="lf-viz best" aria-hidden="true">
      <div className="lf-logos">{CARRIERS.slice(0, 6).map((c, i) => <span key={c.code} style={{ ["--i" as string]: i }}><img src={`/couriers/${c.code}.webp`} alt="" loading="lazy" /></span>)}</div>
      <div className="lf-stars">★★★★★ <small>Best courier picked for every PIN</small></div>
    </div>
  );
}

const ROWS = [
  { pill: "WhatsApp COD confirmation", Icon: Package, h: "Stop fake COD orders before they ship.", p: "Every COD order gets an automatic WhatsApp confirmation. The buyer taps once — only confirmed orders ship.", ticks: ["Fewer RTOs", "Your brand name in the message"], Demo: CodConfirmDemo },
  { pill: "WhatsApp NDR", Icon: MessageCircle, h: "Failed delivery? Buyer reschedules on WhatsApp.", p: "The moment a delivery fails, the buyer gets a WhatsApp message to pick a new day or fix the address — and the re-attempt is booked.", ticks: ["Automatic, every NDR", "More deliveries, fewer returns"], Demo: WaNdrDemo },
  { pill: "NDR calling", Icon: Bot, h: "Our AI calls your buyer when a delivery fails.", p: "An AI agent calls the buyer in Hindi or English, gets a new time or address and books the re-attempt for you.", ticks: ["Calls within minutes", "Hindi + English"], Demo: NdrAiDemo },
  { pill: "Your own store", Icon: Store, h: "Get your own online store.", p: "Your logo, products and checkout — shipping runs on Vishwaship in the background.", ticks: ["Razorpay / Cashfree checkout", "Your Meta Pixel & Google Analytics"], Demo: BrandSiteDemo },
];

const TILES = [
  { Icon: Award, h: "Best-in-class services", p: "100+ courier partners, doorstep pickup, COD paid twice a week, 24x7 live support with your own WhatsApp group.", Viz: BestTile },
  { Icon: LayoutDashboard, h: "Fully open dashboard", p: "Every charge, every rate, every shipment. Nothing hidden — ever.", Viz: DashTile },
  { Icon: Scale, h: "Live weight discrepancy", p: "Weight disputes show up live with proof. Never hidden, never adjusted silently.", Viz: WeightTile },
  { Icon: Ticket, h: "Auto ticket raise", p: "Delays and stuck shipments raise a ticket automatically — we chase the courier for you.", Viz: TicketTile },
];

/** The sign-up page order (owner 2026-12-14): own store first, then WhatsApp COD confirmation, WhatsApp updates, NDR calling. */
const SIGNUP_ROWS = [
  ROWS[3],
  { ...ROWS[0], pill: "WhatsApp security confirmation" },
  { pill: "WhatsApp updates", Icon: Bell, h: "Your buyer gets every update on WhatsApp.", p: "Shipped, out for delivery, delivered — and if a delivery fails, the buyer picks a new day on WhatsApp. Fewer \"where is my order?\" calls for you.", ticks: ["Automatic for every order", "Failed delivery? Buyer reschedules on WhatsApp"], Demo: WaUpdatesDemo },
  ROWS[2],
];

export function LandingFeatures({ storeFirst }: { /** sign-up page order */ storeFirst?: boolean } = {}) {
  return (
    <>
      {(storeFirst ? SIGNUP_ROWS : ROWS).map(({ pill, Icon, h, p, ticks, Demo }, i) => (
        <div key={pill} className={`fr-feat lf-row${i % 2 ? " rev" : ""}`} data-reveal>
          <div className="fr-feat-txt">
            <span className="fr-pill"><Icon size={14} /> {pill}</span>
            <h3>{h}</h3>
            <p>{p}</p>
            <ul className="fr-ticks">{ticks.map((t) => <li key={t}>{t}</li>)}</ul>
          </div>
          <Demo />
        </div>
      ))}

      <div className="lf-tiles">
        {TILES.map(({ Icon, h, p, Viz }, i) => (
          <div key={h} className="lf-tile" data-reveal style={{ ["--i" as string]: i }}>
            <Viz />
            <span className="lf-ic"><Icon size={20} /></span>
            <b>{h}</b>
            <p>{p}</p>
          </div>
        ))}
      </div>

      <div className="fr-carriers" data-reveal aria-label="Courier partners">
        <div className="fr-marq">
          {[...CARRIERS, ...CARRIERS].map((c, i) => <img key={i} src={`/couriers/${c.code}.webp`} alt={i < CARRIERS.length ? c.name : ""} aria-hidden={i >= CARRIERS.length} />)}
        </div>
      </div>
    </>
  );
}
