import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { decrypt, encrypt, maskSecret, safeEqual } from "@/server/security/crypto";
import { randomToken } from "@/server/util/ids";
import { VEHICLES, type PriceRule } from "@/lib/same-day";
import { porterQuote, type PorterConn } from "./porter";

/** Admin → Same Day (Porter): key, mode, margin, vehicles. One row ("porter"); keys are encrypted and never shown again. */
const ID = "porter";
const GST_BPS = 1800;
const T = schema.sameDaySettings;

export async function sameDaySettings() {
  const db = await getDb();
  const [r] = await db.select().from(T).where(eq(T.id, ID));
  if (r) return r;
  await db.insert(T).values({ id: ID }).onConflictDoNothing();
  return (await db.select().from(T).where(eq(T.id, ID)))[0];
}
type Settings = Awaited<ReturnType<typeof sameDaySettings>>;

export function connFor(s: Settings, mode: string): PorterConn | null {
  const enc = mode === "live" ? s.liveKeyEnc : mode === "test" ? s.testKeyEnc : null;
  return enc ? { mode: mode as "live" | "test", apiKey: decrypt(enc) } : null;
}
export const priceRule = (s: Settings): PriceRule => ({ marginBps: s.marginBps, minMarginPaise: s.minMarginPaise, rcmBps: s.rcmBps, gstBps: GST_BPS });
/** Ready to take bookings: switched ON and the key of the chosen mode is saved. */
export const isReady = (s: Settings) => s.enabled && !!connFor(s, s.mode);

/** The secret Porter sends with each status update; made once, on first use. */
export async function webhookToken(): Promise<string> {
  const s = await sameDaySettings();
  if (s.webhookTokenEnc) return decrypt(s.webhookTokenEnc);
  const db = await getDb();
  await db.update(T).set({ webhookTokenEnc: encrypt(randomToken(24)) }).where(and(eq(T.id, ID), isNull(T.webhookTokenEnc)));
  return decrypt((await sameDaySettings()).webhookTokenEnc!);
}
export async function webhookTokenOk(given: string | null) {
  return !!given && safeEqual(given, await webhookToken());
}

export type SaveInput = { mode: string; liveKey?: string; testKey?: string; marginPct: number; minMarginRupees: number; rcmPct: number; vehicles: string[] };
export async function saveSettings(i: SaveInput, by: string): Promise<{ ok: boolean; message: string }> {
  if (!["live", "test"].includes(i.mode)) return { ok: false, message: "Choose Live or Test" };
  if (!(i.marginPct >= 1 && i.marginPct <= 200)) return { ok: false, message: "Margin must be between 1% and 200%" };
  if (!(i.minMarginRupees >= 0 && i.minMarginRupees <= 5000)) return { ok: false, message: "Minimum margin must be between ₹0 and ₹5,000" };
  if (!(i.rcmPct >= 0 && i.rcmPct <= 28)) return { ok: false, message: "GST on Porter's fare must be between 0% and 28%" };
  const vehicles = VEHICLES.map((v) => v.key).filter((k) => i.vehicles.includes(k));
  if (!vehicles.length) return { ok: false, message: "Choose at least one vehicle" };
  const s = await sameDaySettings();
  const live = i.liveKey?.trim(), test = i.testKey?.trim();
  for (const k of [live, test]) if (k && !/^[\x21-\x7e]{16,200}$/.test(k)) return { ok: false, message: "That does not look like a Porter API key" };
  const changed = !!live || !!test || i.mode !== s.mode;
  const hasKey = i.mode === "live" ? live || s.liveKeyEnc : test || s.testKeyEnc;
  const db = await getDb();
  await db.update(T).set({
    mode: i.mode, marginBps: Math.round(i.marginPct * 100), minMarginPaise: Math.round(i.minMarginRupees * 100), rcmBps: Math.round(i.rcmPct * 100), vehicles, updatedAt: new Date(),
    ...(live ? { liveKeyEnc: encrypt(live), liveKeyHint: maskSecret(live) } : {}), ...(test ? { testKeyEnc: encrypt(test), testKeyHint: maskSecret(test) } : {}),
    // a new key or mode must pass the connection test again before customers can book
    ...(changed ? { enabled: false, lastTestOk: null, lastTestAt: null, lastTestMessage: null } : {}),
  }).where(eq(T.id, ID));
  await audit({ actorUserId: by, actorKind: "staff", action: "same_day.settings_saved", targetType: "same_day_settings", targetId: ID, details: { mode: i.mode, marginPct: i.marginPct, minMarginRupees: i.minMarginRupees, rcmPct: i.rcmPct, vehicles, newLiveKey: !!live, newTestKey: !!test } });
  return { ok: true, message: !changed ? "Saved" : hasKey ? "Saved. Now press Test connection." : "Saved. Add the API key next." };
}

/** Asks Porter for one price inside Delhi: free, and it proves the key works. */
export async function testConnection(by: string): Promise<{ ok: boolean; message: string }> {
  const s = await sameDaySettings();
  const c = connFor(s, s.mode);
  if (!c) return { ok: false, message: "Save the API key first" };
  const r = await porterQuote(c, { pickup: { lat: 28.6315, lng: 77.2167 }, drop: { lat: 28.6519, lng: 77.1909 }, name: "Vishwaship", mobile: "9999999999" });
  const ok = r.ok || (r.kind === "rejected" && ["vehicle_not_found", "restricted_location"].includes(r.code));
  const message = r.ok ? `Connected. Porter offers ${r.value.map((v) => v.label).join(", ") || "no vehicle right now"} in Delhi.` : ok ? "Connected. The key works; no vehicle is free in Delhi right now." : `Not connected: ${r.message}`;
  const db = await getDb();
  await db.update(T).set({ lastTestOk: ok, lastTestAt: new Date(), lastTestMessage: message, ...(ok ? {} : { enabled: false }) }).where(eq(T.id, ID));
  await audit({ actorUserId: by, actorKind: "staff", action: "same_day.connection_tested", targetType: "same_day_settings", targetId: ID, details: { ok, mode: s.mode } });
  return { ok, message };
}

export async function setEnabled(on: boolean, by: string): Promise<{ ok: boolean; message: string }> {
  const s = await sameDaySettings();
  if (on && (!connFor(s, s.mode) || !s.lastTestOk)) return { ok: false, message: "Save the API key and pass Test connection first" };
  const db = await getDb();
  await db.update(T).set({ enabled: on, updatedAt: new Date() }).where(eq(T.id, ID));
  await audit({ actorUserId: by, actorKind: "staff", action: on ? "same_day.enabled" : "same_day.disabled", targetType: "same_day_settings", targetId: ID, details: { mode: s.mode } });
  return { ok: true, message: on ? "Bookings are ON" : "Bookings are OFF. Deliveries already booked continue." };
}
