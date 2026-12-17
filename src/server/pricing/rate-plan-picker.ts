import "server-only";
import type { CustomerRateLink } from "@/server/customer-rate-links";
import type { LinkPricing } from "@/server/quotes/service";
import { priceLists } from "@/server/pricing/price-lists";

/**
 * Portal Rate Calculator → "Rates of which plan?" (owner 2026-12-17), only for accounts with the module
 * "rate_plan_picker" (the owner's own account, Penvish Bath Fitting). The plans are the price lists of Admin → Pricing
 * (Gold, Gold Plus, Enterprise, …) as saved now, priced exactly as an account on that list books. Show only: nothing is
 * saved and the account's own rates and bookings do not change. Only id, name and kind leave the server, never margins.
 */
export interface RatePlanOption { id: string; name: string; kind: "zone" | "flat" }

export async function ratePlanOptions(): Promise<RatePlanOption[]> {
  return (await priceLists()).map((l) => ({ id: l.id, name: l.name, kind: l.kind }));
}

export type PickedPlan =
  | { ok: true; plan: RatePlanOption; pricing: LinkPricing }
  /** preparing: a Flat plan's chart for this pickup PIN is being built (about a minute); never show zone prices as Flat */
  | { ok: false; reason: "not_found" | "preparing"; plan?: RatePlanOption };

/** The chosen plan's prices. flatNeeded = a B2C forward shipment, the only kind a Flat plan prices differently. */
export async function pickedPlanPricing(id: string, origin: string, flatNeeded: boolean): Promise<PickedPlan> {
  const l = (await priceLists()).find((x) => x.id === id);
  if (!l) return { ok: false, reason: "not_found" };
  const plan: RatePlanOption = { id: l.id, name: l.name, kind: l.kind };
  const flat = l.kind === "flat" && flatNeeded;
  const link: CustomerRateLink = {
    id: `picker-${l.id}`, brand: l.name, createdAt: new Date(0).toISOString(), origin, plan: flat ? "flat" : "zone", adjBps: 0,
    listId: l.id, listName: l.name, listMargins: l.margins,
  };
  const pricing = await (await import("@/server/customer-rate-view")).linkPricing(link);
  if (flat && !pricing.flat) return { ok: false, reason: "preparing", plan };
  return { ok: true, plan, pricing };
}
