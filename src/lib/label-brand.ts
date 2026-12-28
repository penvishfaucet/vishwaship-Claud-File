/** The customer's brand name on the label: its look and its layout, shared by the label PDF and the live preview. */

/** Fonts every PDF reader has built in; `css` is the same family on screen. */
export const BRAND_FONTS = [
  { key: "modern", name: "Modern", css: "Helvetica, Arial, sans-serif" },
  { key: "classic", name: "Classic", css: "'Times New Roman', Times, serif" },
  { key: "typewriter", name: "Typewriter", css: "'Courier New', Courier, monospace" },
] as const;
export type BrandFont = (typeof BRAND_FONTS)[number]["key"];

/**
 * What the customer can print or leave out on its labels (Label setting, all accounts). Everything prints unless it is
 * switched off, so an account that never opens this keeps its label. The AWB, the courier's barcodes, the receiver's
 * name / address / PIN, PREPAID / COD and the cash to collect are not here: the parcel cannot be delivered without them.
 */
export const LABEL_PRINT_FIELDS = [
  { key: "buyerPhone", name: "Customer phone number", hint: "The receiver's mobile number. The courier still gets it with the booking." },
  { key: "amount", name: "Order amount (prepaid amount)", hint: "Invoice value and product prices. The cash to collect on a COD parcel always stays." },
  { key: "orderNumber", name: "Order and invoice number", hint: "" },
  { key: "orderBarcode", name: "Order number barcode", hint: "On the Full details label. The courier's AWB barcode always stays." },
  { key: "address", name: "Warehouse / return address", hint: "When off, only your business name prints. The courier has the return address in the booking." },
  { key: "phone", name: "Warehouse phone number", hint: "On the Full details label." },
  { key: "gst", name: "GST number (GSTIN)", hint: "" },
] as const;
export type LabelPrintField = (typeof LABEL_PRINT_FIELDS)[number]["key"];
export type LabelPrintFields = Record<LabelPrintField, boolean>;
export const ALL_LABEL_FIELDS = Object.fromEntries(LABEL_PRINT_FIELDS.map((f) => [f.key, true])) as LabelPrintFields;
/** Printed in place of the return address when the customer hides it. */
export const RETURN_ADDRESS_HIDDEN = "If undelivered, return to sender (address with the courier)";
/** The logo area with "Bigger logo area" on: share of the label's width, and how much taller the row gets (mm). */
export const BIG_LOGO = { share: 0.64, fullShare: 0.68, extraMm: 9 } as const;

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
