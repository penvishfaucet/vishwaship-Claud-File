/**
 * WhatsApp offer for Online Store buyers (category Marketing). Only to buyers who said yes; at most one a week;
 * every message tells them how to stop. Starts and ends with fixed text (Meta rejects a leading / trailing variable).
 */
export const PROMO_TEMPLATE: Record<"en" | "hi", string> = {
  en: ["Hello {{buyer_name}},", "Picked for you at {{merchant_name}}: {{product_list}}.", "{{offer_line}}", "Shop now: {{shop_link}}", "Reply STOP to stop these messages."].join("\n"),
  hi: ["नमस्ते {{buyer_name}},", "{{merchant_name}} पर आपके लिए चुने गए प्रोडक्ट: {{product_list}}।", "{{offer_line}}", "अभी खरीदें: {{shop_link}}", "ये मैसेज बंद करने के लिए STOP लिखें।"].join("\n"),
};
export const PROMO_SAMPLE: Record<string, string> = {
  buyer_name: "Ravi", merchant_name: "Your Store", product_list: "Cotton Kurta, Silk Saree and Denim Jacket",
  offer_line: "Use code WEEKEND15 to get 15% off this weekend.", shop_link: "https://vishwaship.in/s/your-store/",
};

/** "A", "A and B", "A, B and C" (at most 3 names, max 100 characters). */
export function productList(titles: string[], lang: "en" | "hi" = "en") {
  const t = [...new Set(titles.map((x) => x.trim()).filter(Boolean))].slice(0, 3).map((x) => (x.length > 40 ? `${x.slice(0, 38)}…` : x));
  const and = lang === "hi" ? " और " : " and ";
  const s = t.length <= 1 ? (t[0] ?? "") : `${t.slice(0, -1).join(", ")}${and}${t[t.length - 1]}`;
  return s.slice(0, 100);
}

/** The offer line: the client's own text, else their coupon, else a friendly line (never empty). */
export function promoOfferLine(cfg: { coupon?: string; offerText?: string }, lang: "en" | "hi" = "en") {
  const text = (cfg.offerText ?? "").trim();
  if (text) return text.slice(0, 120);
  const code = (cfg.coupon ?? "").trim().toUpperCase();
  if (code) return lang === "hi" ? `कूपन ${code} लगाकर अतिरिक्त छूट पाएँ।` : `Use code ${code} at checkout for an extra discount.`;
  return lang === "hi" ? "नए प्रोडक्ट और बेहतरीन दाम - आज ही देखें!" : "New arrivals and great prices - take a look today!";
}

/** When an offer may go: India daytime only (10:00–20:00 IST). */
export const promoHourOk = (now: Date) => { const h = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours(); return h >= 10 && h < 20; };
