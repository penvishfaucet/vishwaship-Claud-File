import "server-only";
import { and, inArray, isNotNull, isNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import type { AccountRate } from "@/lib/account-rate";
import { NON_KYC_DEFAULT, type NonKycMarkup, getSetting } from "@/server/quotes/service";
import { matchList, priceLists } from "@/server/pricing/price-lists";

/**
 * The rates active on each customer account, for the badge on the customer list, the profiles and the lead cards
 * (owner 2026-12-15). Read in bulk and only displayed: booking still prices through the one pricing path.
 * No ids = every account.
 */
export async function accountRates(ids?: string[]): Promise<Map<string, AccountRate>> {
  if (ids && !ids.length) return new Map();
  const db = await getDb();
  const O = schema.orgs, M = schema.markupRules, S = schema.orgSettings;
  const [orgs, rules, settings, lists, nonKyc] = await Promise.all([
    db.select({ id: O.id, kyc: O.kycStatus }).from(O).where(ids ? inArray(O.id, ids) : undefined),
    db.select().from(M).where(and(isNull(M.clearedAt), ids ? inArray(M.orgId, ids) : isNotNull(M.orgId))),
    db.select({ orgId: S.orgId, key: S.key, value: S.value }).from(S).where(and(inArray(S.key, ["price_list", "flat_plan", "rto_cover"]), ids ? inArray(S.orgId, ids) : undefined)),
    priceLists(),
    getSetting<NonKycMarkup>("non_kyc_markup", NON_KYC_DEFAULT),
  ]);
  const own = new Map<string, { m: Record<string, number>; at: Date }>();
  for (const r of rules.sort((a, b) => a.version - b.version)) {
    const o = own.get(r.orgId!) ?? { m: {}, at: r.effectiveFrom };
    o.m[r.provider] = r.bps;
    if (r.effectiveFrom > o.at) o.at = r.effectiveFrom;
    own.set(r.orgId!, o);
  }
  const set = new Map(settings.map((s) => [`${s.orgId}|${s.key}`, s.value as { id?: string | null; at?: string; enabled?: boolean; listId?: string } | null]));
  const nk = { ...NON_KYC_DEFAULT, ...nonKyc.value };
  const span = (m: Record<string, number>) => { const v = Object.values(m); return v.length ? { minBps: Math.min(...v), maxBps: Math.max(...v) } : { minBps: 0, maxBps: 0 }; };
  return new Map(orgs.map((o): [string, AccountRate] => {
    const mine = own.get(o.id), linked = set.get(`${o.id}|price_list`), flat = set.get(`${o.id}|flat_plan`);
    const list = matchList(mine?.m ?? {}, linked?.id, lists);
    const extras: string[] = [];
    if (flat?.enabled && list?.kind !== "flat") extras.push("Flat rates on");
    if (list?.kind === "flat" && !flat?.enabled) extras.push("Flat rates switched off");
    if (set.get(`${o.id}|rto_cover`)?.enabled) extras.push("Forward + RTO plan on");
    // the same rule as nonKycRule(): only accounts without margins of their own
    if (!mine && o.kyc !== "approved" && nk.enabled) return [o.id, { key: "non_kyc", kind: "non_kyc", label: "Non-KYC rate", since: null, extras: [...extras, `${list?.name ?? "Default"} after KYC approval`], minBps: nk.bps, maxBps: nk.bps }];
    if (list) return [o.id, { key: list.id, kind: list.kind === "flat" ? "flat" : list.isDefault ? "default" : "list", label: list.name, since: linked?.id === list.id ? linked.at ?? null : null, extras, ...span(list.margins) }];
    const was = linked?.id ? lists.find((l) => l.id === linked.id) : undefined;
    if (was) extras.unshift(`Changed by hand after "${was.name}"`);
    return [o.id, { key: "own", kind: "own", label: "Own margins", base: was?.name, since: mine?.at.toISOString() ?? null, extras, ...span(mine?.m ?? {}) }];
  }));
}

export async function accountRate(orgId: string): Promise<AccountRate | null> {
  return (await accountRates([orgId])).get(orgId) ?? null;
}
