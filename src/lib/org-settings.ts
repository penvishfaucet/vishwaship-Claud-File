import { z } from "zod";
import { DAILY_WORK_SCHEMA } from "./client-daily";
import { BRAND_FONTS, BRAND_SCALE_MAX, BRAND_SCALE_MIN, type BrandFont, LABEL_PRINT_FIELDS, type LabelPrintField } from "./label-brand";

/** Per-account settings stored in org_settings, validated identically on client and server. */
const code = z.string().regex(/^[a-z0-9-]{2,40}$/);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const logo = z.string().max(210_000).regex(/^$|^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, "Logo must be PNG, JPG or WebP");
/** Label logos are drawn into the label PDF, which takes PNG or JPG only (the upload converts any image to PNG). */
const labelLogo = z.string().max(400_000).regex(/^$|^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/, "Logo must be PNG or JPG");

/** Look of the brand name on the label (fonts, bold, italic, underline, capitals, colour) and the size of the mark in %. */
export const LABEL_BRAND_STYLE = {
  brandFont: z.enum(BRAND_FONTS.map((f) => f.key) as [BrandFont, ...BrandFont[]]).default("modern"),
  brandBold: z.boolean().default(true), brandItalic: z.boolean().default(false), brandUnderline: z.boolean().default(false),
  brandCaps: z.boolean().default(true),
  /** Used on A4 labels; thermal printers print black only. */
  brandColor: hex.default("#000000"),
  /** Percent of the box the logo / name fills; missing on older saves, which use logoSize. */
  brandScale: z.number().int().min(BRAND_SCALE_MIN).max(BRAND_SCALE_MAX).optional(),
};

/** What prints on the label (each on unless switched off) and the bigger logo area. */
export const LABEL_PRINT_OPTIONS = {
  printFields: z.preprocess((x) => x ?? {}, z.object(Object.fromEntries(LABEL_PRINT_FIELDS.map((f) => [f.key, z.boolean().default(true)])) as Record<LabelPrintField, z.ZodDefault<z.ZodBoolean>>)),
  bigLogo: z.boolean().default(false),
};

/** Invoice looks the customer can pick. */
export const INVOICE_TEMPLATES = [
  { key: "classic", name: "Classic" },
  { key: "modern", name: "Modern (colour band)" },
  { key: "minimal", name: "Minimal" },
] as const;

/** Default label format choices: A4 (4 per sheet) or thermal 4 × 6 in. The courier's own label is not offered to customers (owner 2026-12-09). */
export const LABEL_FORMATS = [
  { key: "a4_4up", name: "A4 · 4 labels per page", w: "210mm", h: "297mm" },
  { key: "thermal_4x6", name: "Thermal 4 × 6 in", w: "4in", h: "6in" },
  { key: "full_a4_4up", name: "Full details · A4 (up to 4 per page)", w: "210mm", h: "297mm" },
  { key: "full_4x6", name: "Full details · Thermal 4 × 6 in", w: "4in", h: "6in" },
] as const;

export const ORG_SETTING_SCHEMAS = {
  /** Phase 3: courier recommendation rule, low-wallet alert level, reminders on/off. */
  daily_work: DAILY_WORK_SCHEMA,
  courier_prefs: z.object({ disabled: z.array(code).max(60).default([]), priority: z.array(code).max(60).default([]) }),
  label_settings: z.object({
    // older saves (other A4 layouts, other thermal rolls, the courier's own label) map to the two sizes there are now
    format: z.preprocess((x) => (x === "full_a4_4up" || x === "full_4x6" ? x : typeof x === "string" && x.startsWith("thermal") ? "thermal_4x6" : typeof x === "string" ? "a4_4up" : x), z.enum(LABEL_FORMATS.map((f) => f.key) as [string, ...string[]])).default("a4_4up"),
    showSellerAddress: z.boolean().default(true), showProducts: z.boolean().default(true), showCodAmount: z.boolean().default(true),
    showOrderValue: z.boolean().default(false), showSellerPhone: z.boolean().default(true), showLogo: z.boolean().default(false),
    /** The customer's own logo: the main mark on the Vishwaship label (Vishwaship's logo moves, small, to the side). */
    logo: labelLogo.default(""),
    /** "logo" = the uploaded picture; "text" = the brand name typed below, printed in bold instead of a picture. */
    brandMode: z.enum(["logo", "text"]).default("logo"),
    brandText: z.string().trim().max(40).default(""),
    /** Older size choice, used when brandScale is not set. */
    logoSize: z.enum(["s", "m", "l"]).default("l"),
    ...LABEL_BRAND_STYLE,
    ...LABEL_PRINT_OPTIONS,
  }),
  invoice_settings: z.object({
    businessName: z.string().trim().min(2).max(80), gstin: z.string().trim().toUpperCase().regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Enter a valid 15-character GSTIN").default(""),
    address: z.string().trim().max(300).default(""), phone: z.string().trim().max(20).default(""), email: z.string().trim().email().or(z.literal("")).default(""),
    logo: logo.default(""), prefix: z.string().trim().max(10).regex(/^[A-Za-z0-9/-]*$/).default("INV-"), footer: z.string().trim().max(300).default("Thank you for shopping with us."),
    signatureText: z.string().trim().max(60).default("Authorised signatory"), showHsn: z.boolean().default(true), color: hex.default("#0b1f3a"),
    template: z.enum(INVOICE_TEMPLATES.map((t) => t.key) as [string, ...string[]]).default("classic"),
    logoSize: z.enum(["s", "m", "l"]).default("m"),
  }),
  edd_widget: z.object({
    enabled: z.boolean().default(false), heading: z.string().trim().max(60).default("Check delivery date"), buttonText: z.string().trim().max(24).default("Check"),
    color: hex.default("#f0712c"), processingDays: z.number().int().min(0).max(10).default(1), cutoffHour: z.number().int().min(0).max(23).default(14),
    allowedOrigins: z.array(z.string().trim().url().max(120)).max(10).default([]), showCourier: z.boolean().default(false),
  }),
  /** WhatsApp COD confirmation: the parts of the approved template the client fills in. */
  cod_message: z.object({
    storeName: z.string().trim().max(40).default(""),
    supportPhone: z.string().trim().max(20).regex(/^$|^[+\d][\d\s-]{6,19}$/, "Enter a phone number").default(""),
    note: z.string().trim().max(120).default(""),
    /** Always English since 2026-12-14 (owner: every buyer WhatsApp in formal English); an old saved "hi" reads as "en". */
    language: z.enum(["en", "hi"]).default("en").transform((): "en" => "en"),
  }),
  oms: z.object({
    provider: z.enum(["unicommerce", "easyecom", "vinculum", "browntape", "custom"]), accountName: z.string().trim().min(2).max(80),
    pushShipmentUpdates: z.boolean().default(true), notes: z.string().trim().max(300).default(""),
  }),
  /** WhatsApp review request after delivery: the client's Google review link (used when there is no Online Store) and the delay. */
  review_settings: z.object({
    googleReviewUrl: z.string().trim().max(500).regex(/^$|^https:\/\/\S+$/, "Paste the full https:// link of your Google review page").default(""),
    delayDays: z.number().int().min(1).max(10).default(2),
  }),
  /** Online Store abandoned-cart WhatsApp: the offer in the reminder and when it goes. */
  cart_recovery: z.object({
    coupon: z.string().trim().toUpperCase().max(30).regex(/^[A-Z0-9_-]*$/, "Coupon codes use letters and numbers only").default(""),
    offerText: z.string().trim().max(120).default(""),
    firstAfterMinutes: z.number().int().min(30).max(360).default(60),
    secondReminder: z.boolean().default(true),
  }),
  /** Online Store weekly WhatsApp offers: the coupon / offer line in the message. */
  store_promo: z.object({
    coupon: z.string().trim().toUpperCase().max(30).regex(/^[A-Z0-9_-]*$/, "Coupon codes use letters and numbers only").default(""),
    offerText: z.string().trim().max(120).default(""),
  }),
} as const;
export type OrgSettingKey = keyof typeof ORG_SETTING_SCHEMAS;
export { DAILY_WORK_SCHEMA };
export type OrgSettingValue<K extends OrgSettingKey> = z.output<(typeof ORG_SETTING_SCHEMAS)[K]>;
