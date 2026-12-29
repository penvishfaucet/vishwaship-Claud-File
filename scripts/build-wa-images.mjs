// Builds the header photos of the buyer WhatsApp templates (public/wa/<event>.jpg, 1200×628) in the same style
// as the onboarding photos. All text in formal English (owner 2026-12-14). Run: node scripts/build-wa-images.mjs  (needs sharp, already a Next.js dependency)
import sharp from "sharp";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const logo = readFileSync(join(root, "public/brand/logo-icon.png")).toString("base64");
const NAVY = "#0f1f4b", ORANGE = "#f26a1b", GREEN = "#16a34a", RED = "#dc2626";

// simple white line icons on a 72×72 grid
const ICONS = {
  box: `<path d="M36 8 62 21v30L36 64 10 51V21z" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/><path d="M10 21l26 13 26-13M36 34v30" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>`,
  truck: `<path d="M6 18h36v30H6zM42 28h14l10 11v9H42z" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/><circle cx="18" cy="52" r="7" fill="${ORANGE}" stroke="#fff" stroke-width="5"/><circle cx="54" cy="52" r="7" fill="${ORANGE}" stroke="#fff" stroke-width="5"/>`,
  check: `<circle cx="36" cy="36" r="28" fill="none" stroke="#fff" stroke-width="5"/><path d="M22 37l10 10 18-20" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
  clock: `<circle cx="36" cy="36" r="28" fill="none" stroke="#fff" stroke-width="5"/><path d="M36 20v17l11 7" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/>`,
  pin: `<path d="M36 64S14 42 14 27a22 22 0 0 1 44 0c0 15-22 37-22 37z" fill="none" stroke="#fff" stroke-width="5"/><circle cx="36" cy="27" r="8" fill="#fff"/>`,
  cash: `<rect x="6" y="18" width="60" height="36" rx="6" fill="none" stroke="#fff" stroke-width="5"/><circle cx="36" cy="36" r="9" fill="none" stroke="#fff" stroke-width="5"/>`,
  phone: `<path d="M20 8h14l5 14-8 6a36 36 0 0 0 13 13l6-8 14 5v14a6 6 0 0 1-6 6C30 58 14 42 14 14a6 6 0 0 1 6-6z" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>`,
  cross: `<circle cx="36" cy="36" r="28" fill="none" stroke="#fff" stroke-width="5"/><path d="M25 25l22 22M47 25 25 47" stroke="#fff" stroke-width="6" stroke-linecap="round"/>`,
  star: `<path d="M36 6l9 19 21 3-15 15 4 21-19-10-19 10 4-21L6 28l21-3z" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>`,
};

const STEPS = ["Booked", "Picked up", "In transit", "Out for delivery", "Delivered"];

const IMAGES = {
  cod_confirmation: { title: "Confirm your order", sub: "Cash on Delivery · confirm with a single tap", icon: "cash", accent: GREEN, chips: [["✓", "Confirm Order", GREEN], ["✕", "Cancel Order", RED]] },
  ndr_confirmation: { title: "Delivery missed", sub: "Our courier could not reach you. Try again?", icon: "phone", accent: RED, chips: [["↻", "Deliver again", GREEN], ["↩", "Return the order", NAVY]] },
  order_placed: { title: "Order booked!", sub: "Your order has been booked with the courier", icon: "box", step: 0 },
  pickup_pending: { title: "Packed & ready", sub: "Courier pickup has been scheduled", icon: "clock", step: 0 },
  picked_up: { title: "Picked up!", sub: "Your parcel is on its way", icon: "truck", step: 1 },
  in_transit: { title: "On the way", sub: "The live tracking link is in the message", icon: "pin", step: 2 },
  out_for_delivery: { title: "Out for delivery", sub: "Arriving today. Please keep your phone on", icon: "truck", step: 3 },
  delivered: { title: "Delivered!", sub: "We hope you love it", icon: "check", step: 4, accent: GREEN },
  cancelled: { title: "Order cancelled", sub: "Any questions? Simply reply to this message", icon: "cross", accent: RED },
  review_request: { title: "How was your order?", sub: "Rate it in 30 seconds. It helps us a lot", icon: "star", stars: true },
  store_order_accepted: { title: "Order confirmed!", sub: "The seller has confirmed your order", icon: "check", accent: GREEN, step: 0 },
  store_order_dispatched: { title: "Dispatched!", sub: "Your order has left with the courier", icon: "truck", step: 1 },
  store_order_cancelled: { title: "Order cancelled", sub: "Refund details are in the message", icon: "cross", accent: RED },
  // Vishwaship's own customers (CRM / onboarding): KYC reminder and offers
  "crm-pickup-check": { title: "Was it picked up?", sub: "Tell us in one tap. If not, we will change the courier", icon: "truck", chips: [["✓", "Yes, collected", GREEN], ["✕", "No, not yet", RED]] },
  "crm-wallet-negative": { title: "Wallet is negative", sub: "Please recharge to keep your shipments moving", icon: "cash", accent: RED, cards: [["1", "Tap Recharge", "Button below", ORANGE], ["2", "Add money", "UPI, card, net banking", NAVY], ["3", "All set", "Book new shipments", GREEN]] },
  "crm-kyc-reminder": { title: "KYC pending", sub: "Complete it in 2 minutes to unlock the best rates", icon: "clock", cards: [["1", "PAN card", "Business / owner", ORANGE], ["2", "Aadhaar", "Of the owner", NAVY], ["3", "Cheque", "Cancelled cheque", GREEN]] },
  "crm-offer-rates": { title: "Special rates for you", sub: "The more you ship, the lower your rates", icon: "box", accent: GREEN, cards: [["1", "Custom quote", "Based on your volume", ORANGE], ["2", "COD in wallet", "Straight to you", NAVY], ["3", "Fewer RTOs", "WhatsApp COD confirm", GREEN]] },
  "crm-offer-festive": { title: "Sale season ready?", sub: "Orders will grow. We will handle the shipping", icon: "truck", cards: [["1", "Top couriers", "One dashboard", ORANGE], ["2", "COD + Prepaid", "Both available", NAVY], ["3", "Live tracking", "WhatsApp updates", GREEN]] },
  "onboarding-welcome": { title: "Welcome aboard!", sub: "Just one step left: complete your KYC", icon: "check", accent: GREEN, cards: [["1", "Complete KYC", "PAN, Aadhaar, cheque", ORANGE], ["2", "Share details", "Parcels, weight, city", NAVY], ["3", "Best rates", "Activated by our team", GREEN]] },
  "onboarding-kyc-approved": { title: "KYC approved!", sub: "Your shipping rates are now active", icon: "check", accent: GREEN, cards: [["1", "Book orders", "In 2 minutes", ORANGE], ["2", "Print labels", "And schedule pickups", NAVY], ["3", "COD payments", "Straight to your wallet", GREEN]] },
  "crm-offer-comeback": { title: "We miss you!", sub: "Your rates are still active", icon: "star", accent: ORANGE, cards: [["1", "Book order", "In 2 minutes", ORANGE], ["2", "Pickup", "From your address", NAVY], ["3", "Delivery", "Across India", GREEN]] },
};

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const FONT = "Segoe UI, Arial, sans-serif";

function svg(k) {
  const c = IMAGES[k];
  const parts = [];
  parts.push(`<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff9a3c"/><stop offset="1" stop-color="#ef5d10"/></linearGradient>
    <filter id="sh" x="-10%" y="-10%" width="120%" height="140%"><feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#7a2e00" flood-opacity="0.25"/></filter></defs>`);
  parts.push(`<rect width="1200" height="628" fill="url(#bg)"/>`);
  parts.push(`<circle cx="1080" cy="120" r="230" fill="#fff" opacity="0.08"/><circle cx="1150" cy="600" r="190" fill="#fff" opacity="0.07"/>`);
  // brand
  parts.push(`<rect x="56" y="44" width="64" height="64" rx="16" fill="#fff"/><image href="data:image/png;base64,${logo}" x="64" y="52" width="48" height="48"/>`);
  parts.push(`<text x="136" y="90" font-family="${FONT}" font-size="32" font-weight="700" fill="#fff">vishwaship.com</text>`);
  // icon badge
  parts.push(`<g filter="url(#sh)"><circle cx="1010" cy="250" r="105" fill="${c.accent ?? NAVY}"/></g><g transform="translate(956 196) scale(1.5)">${ICONS[c.icon]}</g>`);
  // headline
  parts.push(`<text x="56" y="235" font-family="${FONT}" font-size="84" font-weight="800" fill="#fff">${esc(c.title)}</text>`);
  parts.push(`<text x="58" y="292" font-family="${FONT}" font-size="34" font-weight="700" fill="${NAVY}">${esc(c.sub)}</text>`);
  // bottom: progress tracker, buttons, or stars
  if (c.step !== undefined) {
    parts.push(`<g filter="url(#sh)"><rect x="56" y="380" width="1088" height="170" rx="26" fill="#fff"/></g>`);
    const x0 = 140, gap = (1060 - 140) / 4;
    parts.push(`<rect x="${x0}" y="441" width="${gap * 4}" height="10" rx="5" fill="#e5e7eb"/><rect x="${x0}" y="441" width="${gap * c.step}" height="10" rx="5" fill="${GREEN}"/>`);
    STEPS.forEach((s, i) => {
      const x = x0 + gap * i, done = i <= c.step, now = i === c.step;
      parts.push(`<circle cx="${x}" cy="446" r="${now ? 26 : 20}" fill="${done ? (now ? ORANGE : GREEN) : "#fff"}" stroke="${done ? "#fff" : "#cbd5e1"}" stroke-width="5"/>`);
      if (done && !now) parts.push(`<path d="M${x - 9} ${446}l6 6 12-13" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`);
      parts.push(`<text x="${x}" y="512" text-anchor="middle" font-family="${FONT}" font-size="25" font-weight="${now ? 800 : 600}" fill="${now ? ORANGE : done ? NAVY : "#94a3b8"}">${s}</text>`);
    });
  } else if (c.cards) {
    c.cards.forEach(([n, t, sub, col], i) => {
      const x = 56 + i * 372;
      parts.push(`<g filter="url(#sh)"><rect x="${x}" y="365" width="344" height="190" rx="24" fill="#fff"/></g>`);
      parts.push(`<circle cx="${x + 52}" cy="417" r="26" fill="${col}"/><text x="${x + 52}" y="427" text-anchor="middle" font-family="${FONT}" font-size="28" font-weight="800" fill="#fff">${n}</text>`);
      parts.push(`<text x="${x + 28}" y="490" font-family="${FONT}" font-size="34" font-weight="800" fill="${NAVY}">${esc(t)}</text>`);
      parts.push(`<text x="${x + 28}" y="530" font-family="${FONT}" font-size="24" font-weight="500" fill="#64748b">${esc(sub)}</text>`);
    });
  } else if (c.chips) {
    c.chips.forEach(([sym, label, col], i) => {
      const x = 56 + i * 420;
      parts.push(`<g filter="url(#sh)"><rect x="${x}" y="400" width="390" height="110" rx="24" fill="#fff"/></g>`);
      parts.push(`<circle cx="${x + 62}" cy="455" r="32" fill="${col}"/><text x="${x + 62}" y="468" text-anchor="middle" font-family="${FONT}" font-size="36" font-weight="800" fill="#fff">${sym}</text>`);
      parts.push(`<text x="${x + 112}" y="467" font-family="${FONT}" font-size="34" font-weight="800" fill="${NAVY}">${esc(label)}</text>`);
    });
  } else if (c.stars) {
    parts.push(`<g filter="url(#sh)"><rect x="56" y="390" width="640" height="130" rx="26" fill="#fff"/></g>`);
    for (let i = 0; i < 5; i++) parts.push(`<g transform="translate(${96 + i * 118} 418) scale(1.05)"><path d="M36 6l9 19 21 3-15 15 4 21-19-10-19 10 4-21L6 28l21-3z" fill="#fbbf24" stroke="#f59e0b" stroke-width="3" stroke-linejoin="round"/></g>`);
  } else {
    parts.push(`<g filter="url(#sh)"><rect x="56" y="400" width="760" height="110" rx="24" fill="#fff"/></g>`);
    parts.push(`<text x="96" y="468" font-family="${FONT}" font-size="34" font-weight="800" fill="${NAVY}">Reply to this message for help</text>`);
  }
  parts.push(`<text x="56" y="596" font-family="${FONT}" font-size="26" font-weight="700" fill="#fff">${k.startsWith("crm-") || k.startsWith("onboarding-") ? "Affordable shipping • Fewer RTOs • COD confirmation on WhatsApp" : "Fast delivery • Live tracking • WhatsApp updates"}</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="628" viewBox="0 0 1200 628">${parts.join("")}</svg>`;
}

mkdirSync(join(root, "public/wa"), { recursive: true });
const only = process.argv[2];
for (const k of Object.keys(IMAGES)) {
  if (only && k !== only) continue;
  await sharp(Buffer.from(svg(k))).jpeg({ quality: 86, mozjpeg: true }).toFile(join(root, `public/wa/${k}.jpg`));
  console.log(`public/wa/${k}.jpg`);
}
