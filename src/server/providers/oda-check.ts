import "server-only";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * ODA (remote area) status of a delivery PIN for B2B rate cards that charge ODA but have no ODA API of their own
 * (Shypfy B2B). Source: the Delhivery B2B account's pincode-serviceability reply, cached 24 h per PIN.
 * null = unknown (no Delhivery B2B account with keys, or it did not answer) — callers then charge ODA, never skip it.
 */
const cache = new Map<string, { at: number; oda: boolean | null }>();
const TTL = 24 * 3600_000;

export async function odaStatus(pin: string, grams: number): Promise<boolean | null> {
  const hit = cache.get(pin);
  if (hit && Date.now() - hit.at < TTL) return hit.oda;
  try {
    const db = await getDb();
    const [acct] = await db.select().from(schema.providerAccounts)
      .where(and(eq(schema.providerAccounts.adapter, "delhivery_b2b"), ne(schema.providerAccounts.status, "archived"), isNotNull(schema.providerAccounts.secretsEnc))).limit(1);
    if (!acct) return null;
    const { providerContext } = await import("./registry");
    const { delhiveryB2bOda } = await import("./delhivery-b2b");
    const r = await delhiveryB2bOda(await providerContext(acct), pin, grams);
    if (!r.ok) return null;
    if (r.value !== null) { cache.set(pin, { at: Date.now(), oda: r.value }); if (cache.size > 20_000) cache.clear(); }
    return r.value;
  } catch { return null; }
}

/**
 * ODA / non-serviceable-zone flags for the calculator's PIN check (owner 2026-12-12), from the same Delhivery B2B
 * pincode reply, cached 24 h. null = unknown (no account or no answer): the calculator then says nothing about ODA.
 */
const flagCache = new Map<string, { at: number; v: { oda: boolean | null; nsz: boolean } }>();
export async function pinFlags(pin: string): Promise<{ oda: boolean | null; nsz: boolean } | null> {
  const hit = flagCache.get(pin);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  try {
    const db = await getDb();
    const [acct] = await db.select().from(schema.providerAccounts)
      .where(and(eq(schema.providerAccounts.adapter, "delhivery_b2b"), ne(schema.providerAccounts.status, "archived"), isNotNull(schema.providerAccounts.secretsEnc))).limit(1);
    if (!acct) return null;
    const { providerContext } = await import("./registry");
    const { delhiveryB2bPinFlags } = await import("./delhivery-b2b");
    const r = await delhiveryB2bPinFlags(await providerContext(acct), pin);
    if (!r.ok) return null;
    flagCache.set(pin, { at: Date.now(), v: r.value });
    if (flagCache.size > 20_000) flagCache.clear();
    return r.value;
  } catch { return null; }
}
