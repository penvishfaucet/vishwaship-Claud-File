/**
 * Store photos at the size the page really needs. Merchants upload up to 1.5 MB per photo (one logo was 1.4 MB and loaded
 * on every page), so storefront <img> tags ask the site's image optimiser for a small WebP instead of the original.
 *
 * In production the photo comes straight from our own host, not through the merchant's domain: that domain runs through
 * Cloudflare's free edge, which Indian internet providers often route via Europe (measured 2026-12-16: 3-5 s there
 * against about 0.6 s from our host for the same photo).
 *
 * Only for <img>: cart lines, variant keys, the Meta feed and order records keep the original /api/store-media/ address.
 */
export const IMG_ORIGIN = process.env.NODE_ENV === "production" ? "https://vishwaship.com" : "";
/** Widths the optimiser accepts (Next.js defaults); any other width is refused. */
export type ImgWidth = 64 | 96 | 128 | 256 | 384 | 640 | 828 | 1080 | 1200 | 1920;

const MEDIA = /^\/api\/store-media\/sm_[A-Za-z0-9]{8,40}\/$/;

/** One photo at one width. Anything that is not an uploaded store photo (demo SVGs, full links) is returned as it is. */
export function sized(src: string, w: ImgWidth): string {
  return MEDIA.test(src) ? `${IMG_ORIGIN}/_next/image/?url=${encodeURIComponent(src)}&w=${w}&q=75` : src;
}

/** "url 384w, url 640w": undefined when the photo cannot be resized. */
export function srcSet(src: string, widths: readonly ImgWidth[]): string | undefined {
  return MEDIA.test(src) ? widths.map((w) => `${sized(src, w)} ${w}w`).join(", ") : undefined;
}

/** src + srcSet + sizes for an <img>; the browser picks the width for its own screen. The last width is the fallback. */
export function imgProps(src: string, widths: readonly ImgWidth[], sizes: string) {
  const set = srcSet(src, widths);
  return { ...(set ? { srcSet: set, sizes } : {}), src: sized(src, widths[widths.length - 1]) };
}
