import "server-only";
import type { CustomerRateLink } from "@/server/customer-rate-links";

/** The sign-up page shows its calculator at this plan (owner 2026-12-14: "Gold Plus" from Admin → Pricing). */
export const SIGNUP_PLAN_NAME = "Gold Plus";
/** Pickup PIN the plan's chart is read from when the visitor has not typed one: Haridwar, our home city. */
const SIGNUP_ORIGIN = "249401";
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The sign-up page calculator's prices: the price list named "Gold Plus" (zone-wise or Flat), exactly as a customised
 * rate link with no account and no extra points would price it. No such list (renamed or deleted) → null, and the
 * calculator falls back to the default rates.
 */
export async function signupPlanLink(): Promise<CustomerRateLink | null> {
  const lists = await (await import("@/server/pricing/price-lists")).priceLists();
  const l = lists.find((x) => norm(x.name) === norm(SIGNUP_PLAN_NAME)) ?? lists.find((x) => norm(x.name).startsWith("goldplus"));
  if (!l) return null;
  return {
    id: "signup-gold-plus", brand: l.name, createdAt: new Date(0).toISOString(),
    origin: SIGNUP_ORIGIN, plan: l.kind === "flat" ? "flat" : "zone", adjBps: 0,
    listId: l.id, listName: l.name, listMargins: l.margins,
  };
}
