/**
 * Abandoned cart recovery WhatsApp (category Marketing). Sent only to buyers who ticked "WhatsApp updates & offers";
 * every message tells them how to stop. Starts and ends with fixed text (Meta rejects a leading / trailing variable).
 */
export const CART_TEMPLATE: Record<"en" | "hi", string> = {
  en: ["Hello {{buyer_name}},", "You left {{item_name}} in your cart at {{merchant_name}}.", "{{offer_line}}", "Complete your order here: {{cart_link}}", "Reply STOP to stop these messages."].join("\n"),
  hi: ["नमस्ते {{buyer_name}},", "आपने {{merchant_name}} पर अपने कार्ट में {{item_name}} छोड़ दिया है।", "{{offer_line}}", "अपना ऑर्डर यहाँ पूरा करें: {{cart_link}}", "ये मैसेज बंद करने के लिए STOP लिखें।"].join("\n"),
};
export const CART_SAMPLE: Record<string, string> = {
  buyer_name: "Ravi", item_name: "Cotton Kurta + 1 more item", merchant_name: "Your Store",
  offer_line: "Use code SAVE10 to get 10% off today.", cart_link: "https://vishwaship.in/s/your-store/cart/?r=abc123",
};
/** The offer line in the message: the client's own text, else their coupon, else a gentle nudge (never empty). */
export function offerLine(cfg: { coupon?: string; offerText?: string }, lang: "en" | "hi" = "en") {
  const text = (cfg.offerText ?? "").trim();
  if (text) return text.slice(0, 120);
  const code = (cfg.coupon ?? "").trim().toUpperCase();
  if (code) return lang === "hi" ? `कूपन ${code} लगाकर अतिरिक्त छूट पाएँ।` : `Use code ${code} at checkout for an extra discount.`;
  return lang === "hi" ? "आपका सामान अभी उपलब्ध है - जल्दी करें!" : "Your items are still available - order before they sell out!";
}
/** STOP / unsubscribe replies (any case, English or Hindi). */
export const isStopReply = (text: string) => /^\s*(stop|unsubscribe|stop all|बंद|बंद करें|रोकें)\s*[.!]?\s*$/i.test(text);
