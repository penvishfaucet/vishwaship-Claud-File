import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { SHIPMOZO_ADAPTERS, SHIPMOZO_NAME, type ShipmozoAccount } from "@/lib/shipmozo-accounts";
import { getDb, schema } from "@/server/db/client";
import { PANEL_BASE, panelSession } from "@/server/weight/shipmozo-panel";
import { listWallets, recordReading } from "./partner-wallets";

/**
 * The money really lying in each courier partner's wallet (owner 2026-12-26: "it must match the partner to the rupee, live").
 * Shipmozo, Shipmozo Plus and QuickPost (B2C + Cargo) are read from the partner itself with the logins already saved.
 * Velocity and Delhivery have no balance API: for them the last balance typed from the panel plus our entries since is shown.
 * Read only: nothing here books, pays or recharges.
 */
export type LiveBalance = { key: string; label: string; adapters: string[]; paise: number; holdPaise: number | null };
export class LiveError extends Error {}
const paise = (v: unknown) => { const t = String(v ?? "").replace(/[,₹\s]/g, ""), x = Number(t); return t && Number.isFinite(x) ? Math.round(x * 100) : null; };

/** The panel session is kept and renewed only when refused, so the partner does not see a new login every few minutes. */
const tokens = new Map<ShipmozoAccount, string>();
async function shipmozo(acct: ShipmozoAccount, f: typeof fetch): Promise<LiveBalance[]> {
  for (const fresh of [false, true]) {
    let token = fresh ? undefined : tokens.get(acct);
    if (!token) {
      const s = await panelSession(f, acct);
      if ("error" in s) { if (s.missing) return []; throw new LiveError(s.error); }
      tokens.set(acct, (token = s.token));
    }
    const r = await f(`${PANEL_BASE}/wallet-balance?${new URLSearchParams({ from: "WEB", auth_key: token })}`, { headers: { accept: "application/json", authorization: `Bearer ${token}`, auth_key: token }, signal: AbortSignal.timeout(20_000) });
    const j = (await r.json().catch(() => ({}))) as { data?: unknown }, row = (Array.isArray(j.data) ? j.data[0] : j.data) as { wallet_balance?: unknown } | undefined, p = paise(row?.wallet_balance);
    if (r.ok && p != null) return [{ key: acct, label: SHIPMOZO_NAME[acct], adapters: [acct], paise: p, holdPaise: null }];
    tokens.delete(acct);
  }
  throw new LiveError(`${SHIPMOZO_NAME[acct]} did not give the wallet balance`);
}
async function quickpost(): Promise<LiveBalance[]> {
  const A = schema.providerAccounts, acct = (await (await getDb()).select().from(A).where(eq(A.adapter, "quickpost"))).find((a) => a.secretsEnc);
  if (!acct) return [];
  if ((await (await import("@/server/weight/quickpost-sync")).quickpostSyncStatus())?.loginRefused) throw new LiveError("QuickPost refused the saved login");
  const r = await (await import("@/server/providers/quickpost")).quickpostWallets(await (await import("@/server/providers/registry")).providerContext(acct));
  if (!r.ok) throw new LiveError(r.error.message);
  return [{ key: "quickpost", label: "QuickPost B2C", adapters: ["quickpost"], ...r.value.main }, ...(r.value.cargo ? [{ key: "quickpost_b2b", label: "QuickPost Cargo (B2B)", adapters: ["quickpost_b2b"], ...r.value.cargo }] : [])];
}

const SOURCES: Array<{ adapters: string[]; read: (f: typeof fetch) => Promise<LiveBalance[]> }> = [
  ...SHIPMOZO_ADAPTERS.map((a) => ({ adapters: [a as string], read: (f: typeof fetch) => shipmozo(a, f) })),
  { adapters: ["quickpost", "quickpost_b2b"], read: () => quickpost() },
];
const tried = new Map<string, number>();
/** Tests only. */
export const _resetLive = () => { tokens.clear(); tried.clear(); };

/** Save one balance: the wallet is made on the first read (it starts from the partner's figure), a reading only when the money changed or half a day passed. */
async function save(b: LiveBalance, now: Date) {
  const db = await getDb(), W = schema.partnerWallets, R = schema.partnerWalletReadings;
  const ids = (await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts).where(inArray(schema.providerAccounts.adapter, b.adapters))).map((x) => x.id);
  if (!ids.length) return;
  let w = (await listWallets()).find((x) => x.active && x.providerAccountIds.some((i) => ids.includes(i)));
  if (!w) {
    const id = `pwl_live_${b.key}`;
    await db.insert(W).values({ id, label: b.label, providerAccountIds: ids, openingPaise: b.paise, openingAt: now, lowBalancePaise: b.paise > 0 ? 50_000 : 0 }).onConflictDoNothing();
    w = (await listWallets()).find((x) => x.id === id && x.active);
    if (!w) return; // switched off by the owner
  }
  const [last] = await db.select().from(R).where(eq(R.walletId, w.id)).orderBy(desc(R.at)).limit(1);
  if (!last || last.source !== "api" || last.actualPaise !== b.paise || +now - +last.at > 12 * 3600_000) await recordReading(w.id, b.paise, "api", null, now, "Read from the partner");
  await db.update(W).set({ lastSyncAt: now, lastSyncError: null, ...(b.holdPaise == null ? {} : { holdPaise: b.holdPaise }) }).where(eq(W.id, w.id));
}

let running: Promise<LiveResult> | null = null;
export type LiveResult = { failed: string[] };
/** Read every partner that can be read, at most once per `maxAgeMs`. One that fails keeps its last figure, marked as failed. */
export function refreshLive(opts: { maxAgeMs?: number; now?: Date; fetchImpl?: typeof fetch } = {}): Promise<LiveResult> {
  return (running ??= run(opts).finally(() => { running = null; }));
}
async function run({ maxAgeMs = 0, now = new Date(), fetchImpl = fetch }: { maxAgeMs?: number; now?: Date; fetchImpl?: typeof fetch }): Promise<LiveResult> {
  const failed: string[] = [];
  await Promise.all(SOURCES.map(async (s) => {
    const key = s.adapters[0];
    if (+now - (tried.get(key) ?? 0) < maxAgeMs) return;
    tried.set(key, +now);
    try { for (const b of await s.read(fetchImpl)) await save(b, now); }
    catch (e) {
      const m = (e as Error).message.slice(0, 200), db = await getDb(), W = schema.partnerWallets;
      failed.push(m);
      const ids = (await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts).where(inArray(schema.providerAccounts.adapter, s.adapters))).map((x) => x.id);
      const hit = (await listWallets()).filter((w) => w.active && w.providerAccountIds.some((i) => ids.includes(i))).map((w) => w.id);
      if (hit.length) await db.update(W).set({ lastSyncError: m }).where(inArray(W.id, hit));
    }
  }));
  return { failed };
}

/** Changes exactly when a shown balance changes: the open page compares it to know when to redraw. */
export async function liveStamp() {
  const db = await getDb(), W = schema.partnerWallets;
  const rows = await db.selectDistinctOn([schema.partnerWalletReadings.walletId], { w: schema.partnerWalletReadings.walletId, p: schema.partnerWalletReadings.actualPaise, e: W.lastSyncError }).from(schema.partnerWalletReadings)
    .innerJoin(W, and(eq(W.id, schema.partnerWalletReadings.walletId), eq(W.active, true))).orderBy(schema.partnerWalletReadings.walletId, desc(schema.partnerWalletReadings.at));
  return rows.map((r) => `${r.w}:${r.p}:${r.e ? 1 : 0}`).join("|");
}
