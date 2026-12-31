import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { SHIPMOZO_ADAPTERS, SHIPMOZO_NAME, type ShipmozoAccount } from "@/lib/shipmozo-accounts";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { panelDate } from "@/server/rto/auto";
import { passbookRows } from "@/server/shipments/partner-cancel";
import { deepPick, panelSession } from "@/server/weight/shipmozo-panel";
import { listWallets } from "./partner-wallets";

/**
 * Cashback a courier partner gives on a recharge (owner 2026-12-31: "it is our profit too").
 * Seen in the Shipmozo Plus passbook: "Wallet Recharged" +50,000, then "Wallet Recharged (Promotion)" +5,500
 * (OR 50K - 11% shipmozo cashback). Read from the passbook, never worked out from a %.
 * Each one is a wallet move of kind "cashback": Finance & Accounts takes it off the direct costs on its own date.
 */
const KEY = "shipmozo_cashback";
type Entry = { id: string; at: string; paise: number; kind: "recharge" | "cashback"; ref: string | null };
type Saved = Partial<Record<ShipmozoAccount, { at: string; entries: Entry[] }>>;

/** Recharge and cashback lines of the panel passbook. Lines of an order are something else. */
export function rechargeLines(rows: Array<Record<string, unknown>>): Entry[] {
  const out: Entry[] = [];
  for (const r of rows) {
    const text = String(r.narration ?? r.description ?? "");
    if (!/recharge|promotion|cash\s*back/i.test(text) || /[0-9a-z]{6}/i.test(String(r.awb_number ?? ""))) continue;
    const amt = Math.round(Number(String(r.amount ?? "").replace(/[₹,\s+-]/g, "")) * 100), type = String(r.type ?? "").toUpperCase(), at = panelDate(r.created_at);
    if (r.id == null || !(amt > 0) || !at || (type !== "DEBIT" && type !== "CREDIT")) { console.error("[cashback] Shipmozo line not understood", r.id, text); continue; }
    const ref = deepPick(r, /^(transaction_?(id|no|number)|txn_?id|reference(_?(id|no))?)$/i);
    out.push({ id: String(r.id), at: at.toISOString(), paise: type === "CREDIT" ? amt : -amt, kind: /promotion|cash\s*back/i.test(text) ? "cashback" : "recharge", ref: ref == null ? null : String(ref).slice(0, 80) });
  }
  return out;
}

const read = async () => (await getSetting<Saved>(KEY, {})).value;

/** Read both Shipmozo passbooks and record each cashback once. The first run goes back 200 days. */
export async function syncCashback(opts: { fetchImpl?: typeof fetch } = {}): Promise<{ added: number; failed: string[] }> {
  const db = await getDb(), P = schema.pricingSettings, M = schema.partnerWalletMoves, A = schema.providerAccounts, f = opts.fetchImpl ?? fetch, saved: Saved = { ...(await read()) }, failed: string[] = [];
  let added = 0;
  for (const acct of SHIPMOZO_ADAPTERS) {
    try {
      const ids = (await db.select({ id: A.id }).from(A).where(eq(A.adapter, acct))).map((x) => x.id);
      const wallet = (await listWallets()).find((w) => w.active && w.providerAccountIds.some((i) => ids.includes(i)));
      if (!wallet) continue;
      const s = await panelSession(f, acct);
      if ("error" in s) { if (!s.missing) failed.push(`${SHIPMOZO_NAME[acct]}: ${s.error}`); continue; }
      const rows = await passbookRows(s.token, saved[acct] ? 45 : 200, f);
      if (!rows.length) { failed.push(`${SHIPMOZO_NAME[acct]}: the passbook came back empty`); continue; }
      const entries = new Map((saved[acct]?.entries ?? []).map((e) => [e.id, e]));
      for (const e of rechargeLines(rows)) entries.set(e.id, e);
      for (const e of entries.values()) {
        if (e.kind !== "cashback") continue;
        const id = `pwm_cb_${acct}_${e.id}`, at = new Date(e.at);
        const near = await db.select().from(M).where(and(eq(M.walletId, wallet.id), inArray(M.kind, ["recharge", "cashback"]), eq(M.amountPaise, e.paise)));
        if (near.some((m) => m.id === id)) continue;
        // an uploaded passbook had recorded this same credit as a recharge: it becomes the cashback, never a second credit
        const same = near.find((m) => m.kind === "recharge" && Math.abs(+m.at - +at) < 60_000);
        if (same) await db.update(M).set({ id, kind: "cashback" }).where(eq(M.id, same.id));
        else await db.insert(M).values({ id, walletId: wallet.id, kind: "cashback", amountPaise: e.paise, at, reference: e.ref, note: "From the Shipmozo passbook", createdBy: null }).onConflictDoNothing();
        added++;
      }
      saved[acct] = { at: new Date().toISOString(), entries: [...entries.values()] };
    } catch (e) { failed.push(`${SHIPMOZO_NAME[acct]}: ${(e as Error).message.slice(0, 160)}`); }
  }
  await db.insert(P).values({ key: KEY, value: saved }).onConflictDoUpdate({ target: P.key, set: { value: saved, updatedAt: new Date() } });
  return { added, failed };
}

/**
 * How much of every rupee spent from the wallet was cashback, per booking account: cashback ÷ (recharges + cashback).
 * Used only to compare partners; the profit itself counts the cashback in full on the day it came.
 */
export async function cashbackRates(): Promise<Map<string, { rate: number; recharged: number; cashback: number }>> {
  const saved = await read(), A = schema.providerAccounts, out = new Map<string, { rate: number; recharged: number; cashback: number }>();
  const accounts = await (await getDb()).select({ id: A.id, adapter: A.adapter }).from(A).where(inArray(A.adapter, [...SHIPMOZO_ADAPTERS]));
  for (const a of accounts) {
    const e = saved[a.adapter as ShipmozoAccount]?.entries ?? [], sum = (k: Entry["kind"]) => e.filter((x) => x.kind === k).reduce((t, x) => t + x.paise, 0), recharged = sum("recharge"), cashback = sum("cashback");
    if (cashback > 0 && recharged > 0) out.set(a.id, { rate: cashback / (recharged + cashback), recharged, cashback });
  }
  return out;
}
