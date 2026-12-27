import { SITE } from "@/lib/site";

/**
 * AI salesman (owner 2026-12-13): Claude reads a lead's WhatsApp chat and writes the next reply in the lead's own
 * language, like a friendly Vishwaship sales executive, plus what it learnt (requirement, step, Hot/Warm/Cold, junk).
 * "draft": the suggestion waits in the inbox / lead page and staff send or edit it. "auto" (owner 2026-12-23): leads that
 * came in after the switch are answered by the AI itself; everyone else stays in "draft". Rules: server/sales-ai/auto.ts.
 * Shared by server and client code: no secrets here.
 */

export const SALES_AI_SETTING = "sales_ai";
export const SALES_AI_MODES = [
  { key: "off", label: "Off — no AI suggestions" },
  { key: "draft", label: "Training mode — AI writes the reply, staff check and send it" },
  { key: "auto", label: "Automatic for new leads — AI answers by itself; older leads and customers wait for staff" },
] as const;
export type SalesAiMode = (typeof SALES_AI_MODES)[number]["key"];

export type SalesAiSettings = {
  mode: SalesAiMode;
  /** The salesman's first name the AI signs and introduces itself with. */
  persona: string;
  /** Owner-editable facts and offers the AI may use (rates, plans, facilities). */
  knowledge: string;
  /** When automatic mode was switched on: only leads created after this are answered automatically. */
  autoSince: string | null;
};

export const DEFAULT_SALES_KNOWLEDGE = `Vishwaship (vishwaship.com / vishwaship.in, head office Haridwar, Uttarakhand) is a pan-India shipping platform for businesses and online sellers.
Facilities: one account for 23+ courier companies (Delhivery, Blue Dart, Xpressbees, Ekart, DTDC, Amazon Shipping and more); compare rates and pick the cheapest or fastest; parcels from ₹28; B2B cargo (10 kg and above) from ₹8 per kg; Cash on Delivery (COD) with payouts twice a week (Wednesday and Saturday); free pickup from the seller's address; labels, tracking and NDR (failed delivery) handling in one panel; weight dispute support; Shopify and online-store integration; a dedicated account manager for regular shippers.
How to start: free sign-up at vishwaship.in/signup, KYC (business documents), first wallet recharge, then book shipments. Rates can be checked any time at vishwaship.com/shipping-rate-calculator.
Plans: our sales team shares a personal rate list (price plan such as Gold plan or Enterprise plan) after understanding the monthly volume; bigger and regular volume gets better rates.
Growth Package (online store + Meta/Google ads + shipping): refundable deposit ₹2,499 + GST, no monthly fee, 1.5% + GST on delivered orders only, ad spend paid by the seller (minimum ₹1,000 per day), minimum 3 months.
Office hours: Monday–Saturday, 10 AM – 7 PM. Phone ${SITE.phone}, WhatsApp ${SITE.whatsapp}, email support@vishwaship.com.`;

export const SALES_AI_DEFAULTS: SalesAiSettings = { mode: "draft", persona: "Rahul", knowledge: DEFAULT_SALES_KNOWLEDGE, autoSince: null };

export function cleanSalesAiSettings(v: Partial<SalesAiSettings> | null | undefined, cur: SalesAiSettings = SALES_AI_DEFAULTS): SalesAiSettings {
  const mode = SALES_AI_MODES.some((m) => m.key === v?.mode) ? (v!.mode as SalesAiMode) : cur.mode;
  const persona = String(v?.persona ?? cur.persona).replace(/[^\p{L} .'-]/gu, "").trim().slice(0, 30) || SALES_AI_DEFAULTS.persona;
  const knowledge = String(v?.knowledge ?? cur.knowledge).trim().slice(0, 8000) || DEFAULT_SALES_KNOWLEDGE;
  const since = v?.autoSince === undefined ? cur.autoSince : v.autoSince;
  return { mode, persona, knowledge, autoSince: since && !Number.isNaN(Date.parse(since)) ? since : null };
}

/** Steps the AI may suggest (Recharge Pending and Converted come only from the customer's real account). */
export const AI_STAGES = ["new", "potential", "follow_up", "interested", "closed"] as const;
export const AI_CLOSE_REASONS = ["junk", "not_interested", "invalid", "duplicate", "dnc", "other"] as const;
export const AI_QUALITIES = ["hot", "warm", "cold", "unrated"] as const;
export const AI_SEGMENTS = ["b2c", "b2b", "both", "other", ""] as const;
export const AI_COD = ["none", "some", "mostly", ""] as const;

/** What one AI turn suggests (saved on the lead's timeline as an "ai_draft" entry). */
export type SalesAiDraft = {
  reply: string;
  language: string;
  stage: (typeof AI_STAGES)[number];
  closeReason: (typeof AI_CLOSE_REASONS)[number] | "";
  quality: (typeof AI_QUALITIES)[number];
  segment: (typeof AI_SEGMENTS)[number];
  codNeed: (typeof AI_COD)[number];
  monthlyShipments: number;
  city: string;
  company: string;
  /** Ready for the owner: wants to start / recharge, big volume, custom deal, or asked for a senior. */
  handToOwner: boolean;
  /** For the owner, always in Hindi: who this is, what they need, what to say. */
  summaryHi: string;
  /** Hours until the next follow-up if they go quiet (0 = none). */
  followUpHours: number;
  /** Automatic mode: may this reply go out without a person reading it first? */
  sendNow: boolean;
};

/** Suggestion meta stored on the activity, plus bookkeeping. */
export type SalesAiDraftMeta = SalesAiDraft & { forInboundAt: string; model: string; inputTokens: number; outputTokens: number; status: "pending" | "sending" | "sent" | "dismissed" | "applied" };
