import "server-only";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Personal Franchise Rate List links (owner 2026-11-26): the same page, made for one firm — its name on the page —
 * and, per link, whether Shipora X rates are included. Stored in pricing_settings (no schema change).
 */
/** marginBps: this link's own margin on courier cost; missing = the page margin (by default the Admin → Pricing defaults). */
export interface RateLink { id: string; firm: string; shipora: boolean; createdAt: string; marginBps?: number }
export const DEFAULT_LINK_MARGIN_BPS = 1000;
export const validLinkMargin = (bps: number) => Number.isInteger(bps) && bps >= 0 && bps <= 10_000;
const KEY = "franchise_rate_links";

export async function listRateLinks(): Promise<RateLink[]> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const v = row?.value;
  return Array.isArray(v) ? (v as RateLink[]).filter((l) => l && typeof l.id === "string" && typeof l.firm === "string") : [];
}

export async function getRateLink(id: string | null | undefined): Promise<RateLink | null> {
  if (!id || !/^[a-z0-9-]{4,80}$/.test(id)) return null;
  return (await listRateLinks()).find((l) => l.id === id) ?? null;
}

async function save(list: RateLink[]) {
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: KEY, value: list })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: list, updatedAt: new Date() } });
}

/** URL id: the firm name as a slug plus a random part, so links cannot be guessed. */
export const linkId = (firm: string) =>
  `${firm.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "firm"}-${randomBytes(4).toString("hex")}`;

export async function createRateLink(firm: string, shipora: boolean, marginBps: number | null = null): Promise<RateLink> {
  if (marginBps != null && !validLinkMargin(marginBps)) throw new Error("Margin must be between 0% and 100%");
  const link: RateLink = { id: linkId(firm), firm: firm.trim().slice(0, 80), shipora, createdAt: new Date().toISOString(), ...(marginBps != null ? { marginBps } : {}) };
  await save([link, ...(await listRateLinks())]);
  return link;
}

export async function updateRateLink(id: string, patch: Partial<Pick<RateLink, "shipora" | "firm" | "marginBps">>) {
  await save((await listRateLinks()).map((l) => (l.id === id ? { ...l, ...patch } : l)));
}

export async function deleteRateLink(id: string) {
  await save((await listRateLinks()).filter((l) => l.id !== id));
}

/** The margin a quote on this page uses: the link's own, else the page (Admin → Franchise Rate List) margin. */
/** null = no fixed margin: each provider's default margin (Admin → Pricing), like the public calculator. */
export const linkMargin = (link: RateLink | null | undefined, pageMarginBps: number | null): number | null => (link && link.marginBps != null && validLinkMargin(link.marginBps) ? link.marginBps : pageMarginBps);

/** A margin typed in an Admin form: blank = null (each provider's default margin from Admin → Pricing), else bps (-1 if not a number). */
export const marginFromForm = (v: FormDataEntryValue | null): number | null => {
  const t = String(v ?? "").trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : -1;
};
