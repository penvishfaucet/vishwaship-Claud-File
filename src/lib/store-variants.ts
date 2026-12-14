import { z } from "zod";

/**
 * Product variant helpers shared by the server, the product editor and the storefront (no server imports).
 * A product has up to 3 options (Colour, Size, Finish …); every combination is a variant with its own price, stock,
 * photos, box size and SKU. Values a variant leaves empty fall back to the product's.
 */

export const OPTION_PRESETS = ["Colour", "Size", "Design", "Material", "Style", "Weight", "Finish", "Length", "Width", "Capacity", "Pattern", "Packaging", "Pack Size"] as const;

/** How an option is shown to buyers. */
export const OPTION_STYLES = {
  buttons: "Buttons",
  swatch: "Colour swatches",
  image: "Photo thumbnails",
  dropdown: "Dropdown",
} as const;
export type OptionStyleKey = keyof typeof OPTION_STYLES;

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const OptionStyle = z.object({
  style: z.enum(["buttons", "swatch", "image", "dropdown"]).default("buttons"),
  /** Swatch colour per value (style "swatch"). */
  swatches: z.record(z.string().max(40), hex).default({}),
});
export type OptionStyle = z.infer<typeof OptionStyle>;
export const OptionStyles = z.record(z.string().max(30), OptionStyle);
export type OptionStyles = z.infer<typeof OptionStyles>;

/** Stored option styles (unknown → buttons; colour-like option names default to swatches only when colours are set). */
export function readOptionStyles(raw: unknown): OptionStyles {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  // keep every valid option; one damaged entry must not reset the others
  const out: OptionStyles = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 10)) {
    const p = OptionStyle.safeParse(v);
    if (p.success && k.length <= 30) out[k] = p.data;
  }
  return out;
}
export const styleOf = (styles: OptionStyles, option: string): OptionStyle => styles[option] ?? { style: "buttons", swatches: {} };

/** Common colour names → swatch colours, so "Gold / Silver / Rose Gold" look right before the merchant picks colours. */
const NAMED: Record<string, string> = {
  gold: "#d4af37", silver: "#c0c0c0", "rose gold": "#b76e79", rosegold: "#b76e79", black: "#111111", white: "#ffffff", red: "#d32f2f",
  blue: "#1e63d6", navy: "#1b2a4a", green: "#2e7d32", yellow: "#f6c90e", orange: "#f57c00", pink: "#ec6fa4", purple: "#7b3fa0",
  grey: "#8a8f98", gray: "#8a8f98", brown: "#7b4a2a", beige: "#e8dcc4", maroon: "#7a1f2b", copper: "#b87333", bronze: "#9c6b30",
  cream: "#f5efdc", teal: "#14857f", "sky blue": "#7cc4f0", olive: "#708238", mustard: "#d9a514", peach: "#f6b48f", lavender: "#b9a3e3",
};
export const guessSwatch = (value: string) => NAMED[value.trim().toLowerCase()] ?? null;

/** Every combination of option values (e.g. Colour 3 × Size 4 = 12). */
export function combinations(lists: string[][]): string[][] {
  if (!lists.length || lists.some((l) => !l.length)) return [];
  return lists.reduce<string[][]>((acc, vals) => acc.flatMap((a) => vals.map((v) => [...a, v])), [[]]);
}
export const comboCount = (lists: string[][]) => (lists.length ? lists.reduce((n, l) => n * l.length, 1) : 0);

/** Automatic SKU from the product SKU / name and the option values: RING-GOLD-7. */
export function autoSku(base: string, values: string[]) {
  const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  const root = clean(base).slice(0, 24) || "SKU";
  return [root, ...values.map((v) => clean(v).slice(0, 12))].filter(Boolean).join("-").slice(0, 60);
}

/** "₹399" or "₹399 – ₹599" for a product card, from the cheapest and dearest variant. */
export function priceRange(prices: number[]) {
  const ok = prices.filter((p) => Number.isFinite(p) && p > 0);
  if (!ok.length) return null;
  return { min: Math.min(...ok), max: Math.max(...ok) };
}

/** Key of a variant's values, case-insensitive (duplicate check). */
export const comboKey = (values: string[]) => values.map((v) => v.trim().toLowerCase()).join("|");
