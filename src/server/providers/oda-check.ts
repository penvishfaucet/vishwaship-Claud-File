import "server-only";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Delivery-PIN facts for B2B rate cards that have no pincode API of their own (Shypfy B2B), read from the Delhivery B2B
 * account's pincode-serviceability reply and cached 24 h per PIN:
 * - oda: is the PIN a remote area (ODA)? null = unknown — callers then charge ODA, never skip it.
 * - delhivery: does Delhivery B2B deliver there (false when it says not serviceable or NSZ)? null = unknown.
 */
type PinFacts = { oda: boolean | null; delhivery: boolean | null };
const cache = new Map<string, { at: number; facts: PinFacts }>();
const TTL = 24 * 3600_000;
const UNKNOWN: PinFacts = { oda: null, delhivery: null };

async function pinFacts(pin: string, grams: number): Promise<PinFacts> {
  const hit = cache.get(pin);
  if (hit && Date.now() - hit.at < TTL) return hit.facts;
  try {
    const db = await getDb();
    const [acct] = await db.select().from(schema.providerAccounts)
      .where(and(eq(schema.providerAccounts.adapter, "delhivery_b2b"), ne(schema.providerAccounts.status, "archived"), isNotNull(schema.providerAccounts.secretsEnc))).limit(1);
    if (!acct) return UNKNOWN;
    const { providerContext } = await import("./registry");
    const { delhiveryB2bPin } = await import("./delhivery-b2b");
    const r = await delhiveryB2bPin(await providerContext(acct), pin, grams);
    if (!r.ok) return UNKNOWN;
    if (r.value.oda !== null || r.value.serviceable !== null) { cache.set(pin, { at: Date.now(), facts: { oda: r.value.oda, delhivery: r.value.serviceable } }); if (cache.size > 20_000) cache.clear(); }
    return { oda: r.value.oda, delhivery: r.value.serviceable };
  } catch { return UNKNOWN; }
}

export async function odaStatus(pin: string, grams: number): Promise<boolean | null> {
  return (await pinFacts(pin, grams)).oda;
}

/** Does Delhivery B2B deliver to this PIN? false only when Delhivery says so (not serviceable / NSZ); null = unknown. */
export async function delhiveryB2bServes(pin: string, grams: number): Promise<boolean | null> {
  return (await pinFacts(pin, grams)).delhivery;
}
