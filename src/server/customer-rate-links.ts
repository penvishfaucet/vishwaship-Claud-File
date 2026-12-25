import "server-only";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Customised rate list links (owner 2026-12-08): a hidden page made for one customer account — "Customised rates for
 * <brand>", the rates activated on that account (zone-wise, Flat or Forward + RTO), a rate calculator and zone search at
 * that account's own prices, and the features. Not linked anywhere on the website and never indexed: only someone the
 * owner sends the link to can open it. Stored in pricing_settings (no schema change).
 */
export type LinkPlan = "zone" | "flat" | "net";
/**
 * orgId: an older link made for a customer account (its activated rates). New links (owner 2026-12-08) need no
 * account, so they can go to someone who has not signed up yet: pickup PIN, plan (zone-wise, Flat or Forward + RTO) and
 * the margin as default ± points — the page, its PDF, calculator and zone search all use exactly these prices.
 */
export interface CustomerRateLink {
  id: string; orgId?: string; brand: string; createdAt: string; by?: string;
  origin?: string; plan?: LinkPlan; adjBps?: number;
  /** Forward + RTO: share of parcels the RTO cover is sized for (bps, 2000 = 20%) */
  coverBps?: number;
  /** Price list activated on the link (owner 2026-12-12: Admin → Pricing → Price lists, e.g. Gold, Enterprise): its
   *  margins replace the default rates; adjBps is then extra points on top. listMargins = the list when the link was made
   *  (used only if the list is deleted later). No listId = the default rates. */
  listId?: string; listName?: string; listMargins?: Record<string, number>;
}
export interface NewLinkInput { brand: string; origin: string; plan: LinkPlan; adjBps: number; coverBps?: number; list?: { id: string; name: string; margins: Record<string, number>; isDefault: boolean } }
const KEY = "customer_rate_links";

export async function listCustomerRateLinks(): Promise<CustomerRateLink[]> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const v = row?.value;
  return Array.isArray(v) ? (v as CustomerRateLink[]).filter((l) => l && typeof l.id === "string" && (typeof l.orgId === "string" || typeof l.origin === "string")) : [];
}

export async function getCustomerRateLink(id: string | null | undefined): Promise<CustomerRateLink | null> {
  if (!id || !/^[a-z0-9-]{8,90}$/.test(id)) return null;
  return (await listCustomerRateLinks()).find((l) => l.id === id) ?? null;
}

/** One change at a time: salesmen make links too (owner 2026-12-26), and two at the same moment must not lose one. */
async function change(f: (list: CustomerRateLink[]) => CustomerRateLink[]) {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${KEY}))`);
    const [row] = await tx.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
    const value = f(Array.isArray(row?.value) ? (row.value as CustomerRateLink[]) : []);
    await tx.insert(schema.pricingSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  });
}

/** URL id: the brand as a slug plus 12 random hex characters, so a link cannot be guessed. */
export const customerLinkId = (brand: string) =>
  `${brand.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "brand"}-${randomBytes(6).toString("hex")}`;

export async function createCustomerRateLink(input: NewLinkInput, by?: string): Promise<CustomerRateLink> {
  const name = input.brand.trim().slice(0, 80);
  if (name.length < 2) throw new Error("Enter the name");
  if (!/^[1-9]\d{5}$/.test(input.origin)) throw new Error("Enter a 6-digit pickup PIN code");
  if (!["zone", "flat", "net"].includes(input.plan)) throw new Error("Choose the rates to send");
  if (!Number.isFinite(input.adjBps) || Math.abs(input.adjBps) > 5000) throw new Error("Margin change must be between -50 and +50 points");
  const list = input.list && !input.list.isDefault ? input.list : null;
  const link: CustomerRateLink = {
    id: customerLinkId(name), brand: name, createdAt: new Date().toISOString(), ...(by ? { by } : {}),
    origin: input.origin, plan: input.plan, adjBps: Math.round(input.adjBps),
    ...(list ? { listId: list.id, listName: list.name, listMargins: { ...list.margins } } : {}),
    ...(input.plan === "net" ? { coverBps: Math.max(200, Math.min(6000, Math.round(input.coverBps ?? 2000))) } : {}),
  };
  await change((l) => [link, ...l]);
  return link;
}

export async function deleteCustomerRateLink(id: string) {
  await change((l) => l.filter((x) => x.id !== id));
}

/** "Sign up" on the page of a link with no account: remembers the link, so the account goes to the salesman who sent it. */
export const customerLinkJoin = (id: string) => `/rate-list/custom/${id}/join/`;
/** The page address (also used by Admin to copy it). */
export const customerLinkPath = (id: string) => `/rate-list/custom/${id}/`;
