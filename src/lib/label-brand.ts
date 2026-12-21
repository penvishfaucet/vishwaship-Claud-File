/** The customer's brand name on the label: its look and its layout, shared by the label PDF and the live preview. */

/** Fonts every PDF reader has built in; `css` is the same family on screen. */
export const BRAND_FONTS = [
  { key: "modern", name: "Modern", css: "Helvetica, Arial, sans-serif" },
  { key: "classic", name: "Classic", css: "'Times New Roman', Times, serif" },
  { key: "typewriter", name: "Typewriter", css: "'Courier New', Courier, monospace" },
] as const;
export type BrandFont = (typeof BRAND_FONTS)[number]["key"];

/** Older saves have Small / Medium / Large instead of a percentage. */
export const LABEL_BRAND_SCALE = { s: 0.55, m: 0.78, l: 1 } as const;
export const BRAND_SCALE_MIN = 30, BRAND_SCALE_MAX = 100;

/** Share of its box the logo / brand name fills (0.3 to 1). */
export function brandScale(ls: { brandScale?: number; logoSize?: string }): number {
  if (typeof ls.brandScale === "number") return Math.min(BRAND_SCALE_MAX, Math.max(BRAND_SCALE_MIN, ls.brandScale)) / 100;
  return LABEL_BRAND_SCALE[ls.logoSize as keyof typeof LABEL_BRAND_SCALE] ?? 1;
}

/** Smallest readable size on a label (points). */
const MIN_SIZE = 5;
export const BRAND_LINE = 1.05;

/**
 * Lines and font size (points) of a brand name in a box of `boxW` x `boxH` points: one line when that is large enough,
 * else two. `measure` gives the width of a text at 10 points. The text is never wider than the box.
 */
export function layoutBrandText(t: string, boxW: number, boxH: number, scale: number, measure: (s: string) => number): { lines: string[]; size: number } {
  const w = boxW * scale, h = boxH * scale;
  const widthFit = (ls: string[], max: number) => Math.min(...ls.map((l) => (max / Math.max(measure(l), 0.01)) * 10));
  let lines = [t], size = Math.min(h * 0.78, widthFit(lines, w));
  if (size < h * 0.4 && t.includes(" ")) {
    const words = t.split(/\s+/);
    for (let i = 1; i < words.length; i++) {
      const two = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
      const sz = Math.min((h * 0.78) / 2 / BRAND_LINE, widthFit(two, w));
      if (sz > size) { lines = two; size = sz; }
    }
  }
  return { lines, size: Math.min(Math.max(MIN_SIZE, size), widthFit(lines, boxW)) };
}

/** True when a colour is too light to read on the white label. */
export function tooLight(hex: string): boolean {
  const lin = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2] + 0.05) < 3;
}
