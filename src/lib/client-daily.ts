/**
 * Phase 3, easy daily work for clients: pure rules shared by server and screens (no database access here).
 */
import { z } from "zod";
import { isFeatured } from "@/lib/featured";
import { pushedOffer } from "@/lib/push-courier";

// ---------- courier recommendation ----------
export const RECOMMEND_RULES = [
  { key: "cheapest", label: "Recommended", hint: "Our recommended courier partner for this parcel when it serves it, otherwise the lowest total price." },
  { key: "fastest", label: "Fastest", hint: "The shortest expected delivery time; price breaks a tie." },
  { key: "best_delivery", label: "Best delivery rate", hint: "The courier that delivered the largest share of your own parcels in the last 90 days." },
] as const;
export type RecommendRule = (typeof RECOMMEND_RULES)[number]["key"];

export const DAILY_WORK_SCHEMA = z.object({
  recommend: z.enum(["cheapest", "fastest", "best_delivery"]).default("cheapest"),
  /** Tell me when the wallet falls below this (paise). 0 = no alert. */
  lowWalletPaise: z.number().int().min(0).max(100_000_00).default(0),
  /** In-portal reminders (low wallet, NDR deadline). Never an automatic charge. */
  reminders: z.boolean().default(true),
});
export type DailyWorkSettings = z.output<typeof DAILY_WORK_SCHEMA>;
export const DAILY_WORK_DEFAULTS: DailyWorkSettings = { recommend: "cheapest", lowWalletPaise: 0, reminders: true };

export interface OfferLike { quoteId: string; carrierCode: string; total: number; etaDays?: number | null; provider?: string | null; featured?: boolean | null; recommended?: boolean | null }
export interface DeliveryRate { carrierCode: string; delivered: number; total: number }
/** A courier needs at least this many finished parcels before its delivery rate is trusted. */
export const MIN_SAMPLE = 20;

/**
 * Which offer to recommend. Always returns one of the given offers (or null when there are none); the price the client
 * pays for any courier is not changed by this. "fastest" and "best_delivery" fall back to the cheapest when the data
 * needed to decide is missing, and say so in `reason`.
 */
export function recommendOffer<T extends OfferLike>(offers: T[], rule: RecommendRule, rates: DeliveryRate[] = []): { offer: T; reason: string } | null {
  if (!offers.length) return null;
  const byPrice = [...offers].sort((a, b) => a.total - b.total);
  const cheapest = byPrice[0];
  if (rule === "fastest") {
    const timed = byPrice.filter((o) => typeof o.etaDays === "number" && o.etaDays! > 0);
    if (!timed.length) return { offer: cheapest, reason: "Delivery times are not known for these couriers, so the cheapest is suggested." };
    const best = timed.sort((a, b) => a.etaDays! - b.etaDays! || a.total - b.total)[0];
    return { offer: best, reason: `Fastest: about ${best.etaDays} day${best.etaDays === 1 ? "" : "s"}.` };
  }
  if (rule === "best_delivery") {
    const rated = byPrice.map((o) => ({ o, r: rates.find((x) => x.carrierCode === o.carrierCode) })).filter((x) => x.r && x.r.total >= MIN_SAMPLE) as Array<{ o: T; r: DeliveryRate }>;
    if (!rated.length) return { offer: cheapest, reason: `Not enough of your own deliveries yet (needs ${MIN_SAMPLE} per courier), so the cheapest is suggested.` };
    const best = rated.sort((a, b) => b.r.delivered / b.r.total - a.r.delivered / a.r.total || a.o.total - b.o.total)[0];
    return { offer: best.o, reason: `Best delivery rate for you: ${Math.round((best.r.delivered / best.r.total) * 100)}% of ${best.r.total} parcels delivered.` };
  }
  // owner 2026-12-26: our Delhivery B2C first, when it serves this parcel
  const push = pushedOffer(offers);
  if (push) return { offer: push, reason: "Recommended for this parcel." };
  // default rule (owner 2026-12-11): the most profitable offer the server marked (src/lib/partner-pick.ts) — on the default
  // margins the cheapest Velocity service — else the best (cheapest) Velocity service, else the cheapest
  const rec = byPrice.find((o) => o.recommended && !(o as { pending?: unknown }).pending);
  if (rec) return { offer: rec, reason: "Recommended for this parcel." };
  const featured = byPrice.find((o) => isFeatured(o) && !(o as { pending?: unknown }).pending);
  if (featured) return { offer: featured, reason: "Recommended for this parcel." };
  return { offer: cheapest, reason: "Cheapest for this parcel." };
}

// ---------- support routing ----------
export const SUPPORT_TEAMS = { operations: "Operations", finance: "Finance", tech: "Tech support", accounts: "Accounts and onboarding" } as const;
export type SupportTeam = keyof typeof SUPPORT_TEAMS;
export type TicketPriority = "urgent" | "high" | "normal";
/** Category → team that handles it, how urgent, and the hours within which the first reply is due. */
const ROUTES: Record<string, { team: SupportTeam; priority: TicketPriority; hours: number }> = {
  shipment: { team: "operations", priority: "normal", hours: 8 },
  pickup: { team: "operations", priority: "high", hours: 4 },
  reattempt: { team: "operations", priority: "high", hours: 4 },
  return: { team: "operations", priority: "high", hours: 4 },
  edit_order: { team: "operations", priority: "high", hours: 4 },
  pod: { team: "operations", priority: "normal", hours: 24 },
  lost_damage: { team: "operations", priority: "urgent", hours: 4 },
  secure_claim: { team: "operations", priority: "urgent", hours: 4 },
  billing: { team: "finance", priority: "normal", hours: 24 },
  recharge: { team: "finance", priority: "urgent", hours: 2 },
  tech: { team: "tech", priority: "normal", hours: 8 },
  account: { team: "accounts", priority: "normal", hours: 24 },
  chat: { team: "operations", priority: "normal", hours: 8 },
};
const FALLBACK = { team: "operations" as SupportTeam, priority: "normal" as TicketPriority, hours: 24 };
export function routeTicket(category: string, createdAt: Date) {
  const r = ROUTES[category] ?? FALLBACK;
  return { team: r.team, priority: r.priority, slaHours: r.hours, slaDueAt: new Date(createdAt.getTime() + r.hours * 3600_000) };
}
export const teamLabel = (k: string | null | undefined) => (k && k in SUPPORT_TEAMS ? SUPPORT_TEAMS[k as SupportTeam] : "Support");

// ---------- first-run checklist ----------
export const CHECKLIST_STEPS = [
  { key: "kyc", label: "Complete KYC", help: "Upload your documents. Booking opens as soon as Vishwaship approves them.", href: "/portal/kyc/", action: "Open KYC" },
  { key: "pickup", label: "Add a pickup address", help: "Where the courier collects your parcels. You can save more than one.", href: "/portal/addresses/", action: "Add address" },
  { key: "wallet", label: "Add money to your wallet", help: "Shipping charges are taken from the wallet when you book.", href: "/portal/recharge/", action: "Recharge" },
  { key: "first_shipment", label: "Book your first shipment", help: "Create an order, compare couriers and print the label.", href: "/portal/orders/new/", action: "Create order" },
] as const;
export type ChecklistKey = (typeof CHECKLIST_STEPS)[number]["key"];
