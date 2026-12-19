/**
 * Which ad a visitor came from (owner 2026-12-19: ads open /signup/ directly). The tags of the first page are kept in
 * this browser tab only (sessionStorage, no cookie) and sent with the sign-up form, also after the Google round trip.
 */
export type AdSource = { source?: string; medium?: string; campaign?: string; term?: string; content?: string; fbclid?: string };

const TAGS: Array<[keyof AdSource, string, number]> = [
  ["source", "utm_source", 80], ["medium", "utm_medium", 80], ["campaign", "utm_campaign", 160],
  ["term", "utm_term", 160], ["content", "utm_content", 160], ["fbclid", "fbclid", 300],
];
export const AD_SOURCE_KEY = "vs_ad_source";

const clean = (get: (key: keyof AdSource, param: string) => unknown): AdSource | null => {
  const out: AdSource = {};
  for (const [key, param, max] of TAGS) {
    const v = get(key, param);
    // eslint-disable-next-line no-control-regex
    if (typeof v === "string") { const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max); if (t) out[key] = t; }
  }
  return out.source || out.campaign || out.fbclid ? out : null;
};

/** The ad tags in a page address, or null when the visitor did not come from a tagged link. */
export const adSourceFromQuery = (search: string) => { const q = new URLSearchParams(search); return clean((_, p) => q.get(p)); };

/** The hidden form field (JSON) back to ad tags; anything unexpected is ignored, never an error. */
export function adSourceFromField(raw: unknown): AdSource | null {
  if (typeof raw !== "string" || !raw || raw.length > 2_000) return null;
  try { const j = JSON.parse(raw) as Record<string, unknown> | null; return j && typeof j === "object" ? clean((k) => j[k]) : null; } catch { return null; }
}
