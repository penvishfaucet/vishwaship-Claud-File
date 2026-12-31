import { B2B_WHATSAPP } from "@/lib/b2b-whatsapp";

/**
 * The ad page /start/: name + number, then WhatsApp (owner 2026-12-31). The lists below were its four questions until
 * then; leads saved with them, and Sales360's filters, still use the keys and labels.
 */
export const START_BUSINESS = [
  { k: "manufacturer", label: "Manufacturer" },
  { k: "d2c", label: "D2C brand / seller" },
  { k: "trader", label: "Trader / reseller" },
  { k: "courier", label: "Courier service business" },
] as const;
export const START_WEIGHT = [
  { k: "under10", label: "Under 10 kg" },
  { k: "over10", label: "More than 10 kg" },
] as const;
export const START_CHANNEL = [
  { k: "shopify", label: "Shopify / WooCommerce" },
  { k: "website", label: "Own website" },
  { k: "social", label: "Instagram / Facebook" },
  { k: "manual", label: "Manual shipping" },
] as const;
export const START_VOLUME = [
  { k: "1-50", label: "1 - 50" },
  { k: "50-200", label: "50 - 200" },
  { k: "200-500", label: "200 - 500" },
  { k: "500-1000", label: "500 - 1000" },
  { k: "1000-2000", label: "1000 - 2000" },
  { k: "2000+", label: "2000+" },
] as const;

type Opt = ReadonlyArray<{ k: string; label: string }>;
export const startLabel = (list: Opt, k: string) => list.find((o) => o.k === k)?.label ?? k;
export const startKeys = <T extends Opt>(list: T) => list.map((o) => o.k) as [T[number]["k"], ...T[number]["k"][]];

/** /start/ opens the owner's WhatsApp with this message; a phone-app number, so CRM gets the lead from the form, not the chat. */
export const startWhatsAppLink = (name: string) =>
  `https://wa.me/${B2B_WHATSAPP}?text=${encodeURIComponent(`Hello Vishwaship, I am ${name.trim()}. I want to know your shipping rates. Please share the details.`)}`;
