import { z } from "zod";
import { colourNames, isColourOption } from "./store-variants";

/**
 * Linked listings: separate products (own photos, price, stock, link) that are the same item in another colour / design.
 * The buyer sees them side by side on the product page and opens the other listing with one tap, as on Amazon or Flipkart.
 */
export const MAX_LINKED = 30;
export const LINK_OPTIONS = ["Colour", "Design", "Model", "Pattern", "Finish", "Material", "Size", "Pack Size"] as const;

/** What the product editor sends: the whole family. `value` is this listing's own value; items are the other listings. */
export const LinkedInput = z.object({
  option: z.string().trim().min(1, "Name what is different (e.g. Colour)").max(30),
  value: z.string().trim().max(40),
  items: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{4,64}$/), value: z.string().trim().max(40) })).max(MAX_LINKED - 1),
});
export type LinkedInput = z.infer<typeof LinkedInput>;

export type LinkInfo = { option: string; value: string; sort: number };
export function readLinkInfo(raw: unknown): LinkInfo | null {
  const x = raw as Partial<LinkInfo> | null;
  return x && typeof x.option === "string" && typeof x.value === "string" && x.option && x.value ? { option: x.option, value: x.value, sort: Number(x.sort) || 0 } : null;
}

/** First thing that is wrong with a family, in words for the merchant (null = fine). */
export function linkProblem(l: LinkedInput, ownOptions: string[]): string | null {
  if (!l.items.length) return null;
  const opt = l.option.trim();
  if (!opt) return "Name what is different between the linked listings (e.g. Colour)";
  if (ownOptions.some((o) => o.trim().toLowerCase() === opt.toLowerCase())) return `This product already has ${opt} variants. Link the listings by another name, or remove the ${opt} option from Variants.`;
  const vals = [l.value, ...l.items.map((i) => i.value)].map((v) => v.trim().toLowerCase());
  if (vals.some((v) => !v)) return `Write the ${opt.toLowerCase()} of every linked listing`;
  const twice = vals.find((v, i) => vals.indexOf(v) !== i);
  if (twice) return `Two linked listings have the same ${opt.toLowerCase()} (${twice}). Give each one its own.`;
  return null;
}

/** A colour named in the title ("Orange Cotton Shirt" → "Orange"), so the merchant rarely has to type it. */
export function guessValue(title: string, option: string) {
  if (!isColourOption(option)) return "";
  const t = ` ${title.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const hit = [...colourNames].sort((a, b) => b.length - a.length).find((v) => t.includes(` ${v} `));
  return hit ? hit.replace(/\b[a-z]/g, (x) => x.toUpperCase()) : "";
}
