import "server-only";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Customised rate list links (owner 2026-12-08): a hidden page made for one customer account — "Customised rates for
 * <brand>", the rates activated on that account (zone-wise, Flat or Forward + RTO), a rate calculator and zone search at
 * that account's own prices, and the features. Not linked anywhere on the website and never indexed: only someone the
 * owner sends the link to can open it. Stored in pricing_settings (no schema change).
 */
export interface CustomerRateLink { id: string; orgId: string; brand: string; createdAt: string; by?: string }
const KEY = "customer_rate_links";

export async function listCustomerRateLinks(): Promise<CustomerRateLink[]> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const v = row?.value;
  return Array.isArray(v) ? (v as CustomerRateLink[]).filter((l) => l && typeof l.id === "string" && typeof l.orgId === "string") : [];
}

export async function getCustomerRateLink(id: string | null | undefined): Promise<CustomerRateLink | null> {
  if (!id || !/^[a-z0-9-]{8,90}$/.test(id)) return null;
  return (await listCustomerRateLinks()).find((l) => l.id === id) ?? null;
}

async function save(list: CustomerRateLink[]) {
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: KEY, value: list })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: list, updatedAt: new Date() } });
}

/** URL id: the brand as a slug plus 12 random hex characters, so a link cannot be guessed. */
export const customerLinkId = (brand: string) =>
  `${brand.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "brand"}-${randomBytes(6).toString("hex")}`;

export async function createCustomerRateLink(orgId: string, brand: string, by?: string): Promise<CustomerRateLink> {
  const name = brand.trim().slice(0, 80);
  if (name.length < 2) throw new Error("Enter the brand name");
  const link: CustomerRateLink = { id: customerLinkId(name), orgId, brand: name, createdAt: new Date().toISOString(), ...(by ? { by } : {}) };
  await save([link, ...(await listCustomerRateLinks())]);
  return link;
}

export async function deleteCustomerRateLink(id: string) {
  await save((await listCustomerRateLinks()).filter((l) => l.id !== id));
}

/** The page address (also used by Admin to copy it). */
export const customerLinkPath = (id: string) => `/rate-list/custom/${id}/`;
