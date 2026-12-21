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
export const colourNames = Object.keys(NAMED);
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

/** Colour-like options get swatches and one photo per value. */
export const isColourOption = (name: string) => /colou?r|shade|metal/i.test(name);

/** One-tap values offered under an option. */
export function valueSuggestions(option: string): string[] {
  const o = option.trim().toLowerCase();
  if (isColourOption(o)) return ["Black", "White", "Red", "Blue", "Green", "Yellow", "Pink", "Gold", "Silver"];
  if (/pack/.test(o)) return ["Pack of 1", "Pack of 2", "Pack of 3", "Pack of 5"];
  if (/size/.test(o)) return ["XS", "S", "M", "L", "XL", "XXL", "Free Size"];
  if (/weight/.test(o)) return ["100 g", "250 g", "500 g", "1 kg", "2 kg", "5 kg"];
  if (/capacity/.test(o)) return ["250 ml", "500 ml", "1 L", "2 L", "5 L"];
  if (/material/.test(o)) return ["Cotton", "Polyester", "Silk", "Wood", "Steel", "Brass", "Plastic"];
  return [];
}

/** "S, M, L" → S / M / L: trimmed, no repeats (any letter case), at most 50 of 40 letters. */
export function mergeValues(list: string[], text: string): string[] {
  const out = [...list];
  for (const raw of text.split(/[,;\n]/)) {
    const v = raw.trim().slice(0, 40);
    if (v && out.length < 50 && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

type Row = { id: string | null; values: string[] };
const eq = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** A removed combination stays removed; a blank in it (its option had no value yet) covers every value. */
const covers = (gone: string[], vals: string[]) => gone.length === vals.length && gone.every((g, i) => !g || eq(g, vals[i]));

/**
 * The variant rows for the option values, keeping what the merchant already typed. An option without a value yet counts
 * as one blank value, so adding "Size" to a product with colours keeps every colour's row. A row (and its saved id)
 * moves to a new combination only by filling such a blank; any other new row comes from make(), with its closest row.
 * `original` = the saved rows: a value that was removed and added again gets its saved row back.
 */
export function rebuildVariants<T extends Row>(lists: string[][], current: T[], original: T[], removed: string[][], make: (values: string[], like: T | null) => T): T[] {
  if (!lists.some((l) => l.length)) return [];
  const combos = combinations(lists.map((l) => (l.length ? l : [""]))).filter((v) => !removed.some((g) => covers(g, v)));
  const byKey = new Map(current.map((r) => [comboKey(r.values), r]));
  const saved = new Map(original.map((r) => [comboKey(r.values), r]));
  const exact = combos.map((v) => byKey.get(comboKey(v)));
  const used = new Set(exact.flatMap((r) => (r?.id ? [r.id] : [])));
  const filled = new Set<T>();
  return combos.map((vals, i) => {
    const old = saved.get(comboKey(vals));
    const oldFree = old?.id && !used.has(old.id) ? old : null;
    const same = exact[i];
    if (same) {
      if (same.id || !oldFree) return { ...same, values: vals };
      used.add(oldFree.id!);
      return { ...same, id: oldFree.id, values: vals };
    }
    const blank = current.find((r) => !filled.has(r) && !(r.id && used.has(r.id)) && r.values.some((x) => !x) && covers(r.values, vals));
    if (blank) { filled.add(blank); if (blank.id) used.add(blank.id); return { ...blank, values: vals }; }
    if (oldFree) { used.add(oldFree.id!); return { ...oldFree, values: vals }; }
    let like: T | null = null, best = -1;
    for (const r of current) { const n = r.values.filter((x, j) => eq(x, vals[j] ?? "")).length; if (n > best) { best = n; like = r; } }
    return make(vals, like);
  });
}
