/** Storefront view models (plain data, safe to pass to client components). */
export type SfCategory = { id: string; name: string; slug: string };
export type SfVariant = {
  id: string; title: string; values: string[]; pricePaise: number; comparePaise: number | null; inStock: boolean; image?: string | null;
  /** This variant's own gallery (urls); empty = the product gallery. */
  images?: string[];
  sku?: string | null;
  /** Units left, only when it is low (≤ 5) — "Only 3 left". */
  left?: number | null;
};
/** How each option is shown (buttons / colour swatches / photo thumbnails / dropdown) and swatch colours. */
export type SfOptionStyles = Record<string, { style: "buttons" | "swatch" | "image" | "dropdown"; swatches: Record<string, string> }>;
export type SfProduct = {
  id: string; title: string; slug: string; description: string;
  pricePaise: number; comparePaise: number | null; images: string[];
  inStock: boolean; featured: boolean; categorySlug: string | null;
  seo: { title?: string; description?: string };
  /** Option names (e.g. ["Size","Colour"]); empty when the product has no variants. */
  options: string[];
  variants: SfVariant[];
  optionStyles?: SfOptionStyles;
  /** Dearest variant price (cards show "₹399 – ₹599"); null when all cost the same or no variants. */
  priceMaxPaise?: number | null;
  /** Alt text per image url. */
  imageAlts?: Record<string, string>;
  brand?: string | null;
  /** Running sale on this product (prices above already include it). */
  sale: { name: string; percentOff: number } | null;
  /** Published reviews. */
  rating: { avg: number; count: number } | null;
  /** Units sold in the last 90 days (placed orders, not cancelled or refunded). Drives Best Sellers. */
  sold: number;
  /** Add-ons: merchant-chosen compatible products first, then products often bought in the same order. */
  addons: string[];
  /** Listings of the same item in other colours / designs, this one included (at least 2), in the merchant's order. */
  linked?: SfLinked | null;
  /** ISO time the product was added (Newest sort). */
  createdAt: string;
  /** Filterable attributes (Finish = Chrome…) and product page details. */
  attributes: Array<{ name: string; value: string }>;
  details: { highlights: string; specs: Array<{ label: string; value: string }>; usage: string; inBox: string; care: string; warranty: string };
};
export type SfLinked = { option: string; items: Array<{ id: string; slug: string; title: string; value: string; image: string | null; pricePaise: number; inStock: boolean }> };
/** Small product card data for the cart drawer and add-on rows (client components). */
export type SfMini = { id: string; slug: string; title: string; image: string | null; pricePaise: number; comparePaise: number | null; hasOptions: boolean; inStock: boolean };
