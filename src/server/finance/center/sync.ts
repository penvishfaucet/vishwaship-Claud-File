import "server-only";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";

/** "Sync now": every automatic source once. One that fails is named and does not stop the others. */
const KEY = "finance_last_sync";
export type LastSync = { at: string; parts: Array<{ name: string; ok: boolean; text: string }> };
export const lastSync = async () => (await getSetting<LastSync | null>(KEY, null)).value;
export async function syncAll(actor: string): Promise<LastSync> {
  const jobs: Array<[string, () => Promise<string>]> = [
    ["Recurring expenses", async () => `${await (await import("./recurring")).runSchedules()} new`],
    ["Courier wallets", async () => { await (await import("../partner-wallets")).syncPartnerWallets(); const { failed } = await (await import("../wallet-live")).refreshLive(); if (failed.length) throw new Error(failed.join("; ")); return "checked"; }],
    ["Shipmozo cashback", async () => { const { added, failed } = await (await import("../cashback")).syncCashback(); if (failed.length) throw new Error(failed.join("; ")); return `${added} new`; }],
    ["Meta ads", async () => { const r = await (await import("../meta-ads")).syncMetaAds(); return r ? "updated" : "not connected"; }],
    ["WhatsApp bill", async () => { const r = await (await import("../meta-whatsapp-spend")).syncWhatsappSpend(); return r ? "updated" : "not connected"; }],
  ];
  const parts = await Promise.all(jobs.map(async ([name, f]) => { try { return { name, ok: true, text: await f() }; } catch (e) { return { name, ok: false, text: (e as Error).message.slice(0, 120) }; } }));
  const value = { at: new Date().toISOString(), parts }, T = schema.pricingSettings;
  await (await getDb()).insert(T).values({ key: KEY, value }).onConflictDoUpdate({ target: T.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId: actor, actorKind: "staff", action: "finance.sync", targetType: "setting", targetId: KEY, details: { parts } });
  return value;
}
