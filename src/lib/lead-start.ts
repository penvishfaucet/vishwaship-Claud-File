/**
 * The short ad form at /start/ (owner 2026-12-10): four taps and a name, then WhatsApp opens with the answers typed.
 * Keys are stored on the CRM lead; labels are what the visitor sees and what arrives on WhatsApp.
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

/** The message WhatsApp opens with, so the team sees every answer before the first reply. */
export function startWhatsAppText(v: { name: string; mobile?: string; business: string; weight: string; channel: string; volume: string }) {
  return [
    `Hi Vishwaship, I am ${v.name.trim()}.`,
    ...(v.mobile ? [`- Mobile: ${v.mobile}`] : []),
    `- Business: ${startLabel(START_BUSINESS, v.business)}`,
    `- Parcel weight: ${startLabel(START_WEIGHT, v.weight)}`,
    `- Sells through: ${startLabel(START_CHANNEL, v.channel)}`,
    `- Monthly shipments: ${startLabel(START_VOLUME, v.volume)}`,
    `Please share your shipping rates.`,
  ].join("\n");
}
