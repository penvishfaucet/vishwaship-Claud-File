import "server-only";
import { inArray } from "drizzle-orm";
import { addB2bOffers, canAddB2b } from "@/lib/booking-offers";
import { sortByCustomerPrice } from "@/lib/offer-order";
import { chargeableKg } from "@/lib/payment";
import { b2bThresholdGrams } from "@/server/site/content";
import { getDb, schema } from "@/server/db/client";
import type { QuoteRequest } from "@/server/providers/types";
import { getQuotes } from "./service";

/** The shipment type every courier list uses: by weight (chargeable = actual or volumetric, whichever is higher). FOD and Vishwaship Secure are B2B only. */
export async function modeByWeight(req: Pick<QuoteRequest, "packages" | "paymentType" | "rov">): Promise<"B2C" | "B2B"> {
  if (req.paymentType === "fod" || req.rov === "carrier") return "B2B";
  const kg = chargeableKg(req.packages.map((p) => ({ count: p.count, lengthCm: p.lengthMm / 10, breadthCm: p.breadthMm / 10, heightCm: p.heightMm / 10, weightKg: p.actualWeightGrams / 1000 })));
  return Math.round(kg * 1000) >= (await b2bThresholdGrams()) ? "B2B" : "B2C";
}

/**
 * THE courier list (owner 2026-12-24: calculator and booking are one system). The rate calculators, the booking screen, a saved
 * order's courier list, bulk booking and Auto-Assign all call this with the same shipment and so show the same rates: every
 * rate the courier partners return, plus our margin. The type follows the weight, whatever the order was saved as; a light
 * parcel also gets the B2B (LTL) services (src/lib/booking-offers.ts).
 */
export async function bookingQuotes(shipment: Omit<QuoteRequest, "mode"> & { mode?: string }, orgId: string | null, opts: Parameters<typeof getQuotes>[2] = {}): ReturnType<typeof getQuotes> {
  const req: QuoteRequest = { ...shipment, mode: await modeByWeight(shipment) };
  if (!canAddB2b(req)) return getQuotes(req, orgId, opts);
  const [b2c, b2b] = await Promise.all([
    getQuotes(req, orgId, opts),
    getQuotes({ ...req, mode: "B2B" }, orgId, opts).catch((e) => { console.error("[booking quotes b2b]", (e as Error).message); return null; }),
  ]);
  if (!b2b?.offers.length) return b2c;
  // accounts that sell B2C: also when their B2C answer failed this time, their B2B-margin price must not take its place
  const ids = [...new Set(b2b.offers.map((o) => o.providerAccountId).filter((x): x is string => !!x))];
  const rows = ids.length ? await (await getDb()).select({ id: schema.providerAccounts.id, cfg: schema.providerAccounts.configPublic }).from(schema.providerAccounts).where(inArray(schema.providerAccounts.id, ids)) : [];
  const b2cAccounts = rows.filter((r) => (r.cfg as Record<string, unknown> | null)?.service === "B2C").map((r) => r.id);
  // "Recommended" stays the B2C list's own pick
  const extra = b2b.offers.map((o) => (o.recommended ? { ...o, recommended: false } : o));
  const offers = sortByCustomerPrice(addB2bOffers(b2c.offers, extra, b2cAccounts));
  const b2bAccounts = new Set(rows.map((r) => r.id).filter((id) => !b2cAccounts.includes(id)));
  // "no B2C courier is active" makes no sense once B2B services are listed
  return { offers, errors: b2c.offers.length ? b2c.errors : [], statuses: [...b2c.statuses, ...b2b.statuses.filter((s) => b2bAccounts.has(s.accountId))] };
}
