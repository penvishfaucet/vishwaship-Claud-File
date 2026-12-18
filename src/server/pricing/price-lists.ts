import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { newId } from "@/server/util/ids";
import { CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY, serviceMarkupKey } from "@/server/pricing/engine";
import { saveClientMargins, setMarkup } from "@/server/pricing/rules";

/**
 * Owner-named price lists (owner 2026-12-11), on top of the one pricing path (markup_rules → pickMarkup → priceQuote):
 *  - a list = a name + a margin % per courier-partner key (CLIENT_MARGIN_PROVIDERS keys, "*" = all other couriers);
 *  - the first list, "Current default", is today's provider defaults — nothing changes when lists start;
 *  - a new list changes nothing until the owner activates it (owner 2026-12-11). "Make default" writes its margins as
 *    the provider defaults, so NEW accounts, the website and portal calculators, booking and the default rate PDF use
 *    it (default PDF = calculator = booking). Every EXISTING account that was on the defaults is first pinned to the
 *    old default list (its margins copied as the account's own), so existing customers keep their rates;
 *  - the default list's margins CAN be edited (owner 2026-12-18): saving them writes them as the provider defaults, so
 *    every account that follows the defaults (no own margins), the calculators, booking and the default PDF get the new
 *    rates at once; accounts pinned to an older list or with own margins keep theirs. A provider default edited directly
 *    in Admin → Pricing writes back into the list;
 *  - activating a list on an account copies it into that account's own margins (the existing client margins), and
 *    remembers the list (org setting "price_list"). Saving a list later re-applies it to every account still on it
 *    whose margins were not changed by hand since — so list edits flow to its accounts, hand edits are never lost.
 * Margins are 0–500% (never negative); the booking floor (sellsBelowCost) is unchanged. Every change is audited.
 *
 * Flat rate plans (owner 2026-12-13): a list of kind "flat" holds margins in the same way, but stands for the all-India
 * Flat rate built from them (flatRate: zone prices averaged over the admin's default zone mix, never below average
 * cost + the safety margin) — exactly the Flat rates its link PDF and link calculator show. Activating it on an account
 * copies its margins, switches the Flat plan on with the default zone mix (flat_plan.mix = "default", so the account
 * pays what the PDF showed) and builds the account's Rate Chart at once. Flat lists are never the default.
 */
export type ListMargins = Record<string, number>;
export type ListKind = "zone" | "flat";
export interface PriceList { id: string; name: string; margins: ListMargins; isDefault: boolean; kind: ListKind; version: number; updatedAt: Date }

/** The keys a list sets, in display order ("*" last = all other couriers). */
export const LIST_KEYS: Array<{ key: string; label: string }> = [
  ...CLIENT_MARGIN_PROVIDERS.map((p) => ({ key: p.key, label: p.label })),
  { key: GLOBAL_MARKUP_KEY, label: "All other couriers" },
];
const MAX_BPS = 50_000;

/** Full, valid margins: every key, whole bps between 0% and 500%. Throws otherwise. */
export function cleanMargins(m: Record<string, unknown>): ListMargins {
  const out: ListMargins = {};
  for (const { key, label } of LIST_KEYS) {
    const v = Number(m[key]);
    if (!Number.isInteger(v) || v < 0 || v > MAX_BPS) throw new Error(`${label}: margin must be between 0% and 500%`);
    out[key] = v;
  }
  return out;
}

/**
 * A courier partner added after the list was saved has no margin of its own in it: booking prices it at the list's "*"
 * (all other couriers), so the list shows and saves that figure — never 0% (owner 2026-12-17: QuickPost and Ekart
 * Direct showed 0%, and Save & apply would have stored it).
 */
const filled = (m: ListMargins): ListMargins => ({ ...Object.fromEntries(LIST_KEYS.map(({ key }) => [key, m[GLOBAL_MARKUP_KEY]])), ...m });

const view = (r: typeof schema.priceLists.$inferSelect): PriceList => ({ id: r.id, name: r.name, margins: filled(r.margins as ListMargins), isDefault: r.isDefault, kind: r.kind === "flat" ? "flat" : "zone", version: r.version, updatedAt: r.updatedAt });

/**
 * Today's provider-default margin per list key, read with the same lookup booking uses
 * (rate-studio defaultMarginTable). Imported lazily: rate-studio imports this module.
 */
async function currentDefaults(): Promise<ListMargins> {
  return cleanMargins(await (await import("@/server/rate-studio")).defaultMarginTable());
}

/** All live lists, default first. Creates the "Standard" default list from today's defaults the first time. */
export async function priceLists(): Promise<PriceList[]> {
  const db = await getDb();
  let rows = await db.select().from(schema.priceLists).where(isNull(schema.priceLists.archivedAt)).orderBy(asc(schema.priceLists.createdAt));
  if (!rows.some((r) => r.isDefault)) {
    const margins = await currentDefaults();
    await db.insert(schema.priceLists).values({ id: newId("pl"), name: "Current default", margins, isDefault: true, createdBy: "system" }).onConflictDoNothing();
    rows = await db.select().from(schema.priceLists).where(isNull(schema.priceLists.archivedAt)).orderBy(asc(schema.priceLists.createdAt));
  }
  return rows.map(view).sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

export async function defaultPriceList(): Promise<PriceList> {
  return (await priceLists()).find((l) => l.isDefault)!;
}

async function getList(id: string): Promise<PriceList> {
  const l = (await priceLists()).find((x) => x.id === id);
  if (!l) throw new Error("Price list not found");
  return l;
}

/**
 * The provider-default key booking reads for a list key: the one already saved (service key first, then the
 * adapter's), else the service key — Delhivery Direct adapters use their plain adapter key.
 */
async function defaultRuleKey(listKey: string): Promise<string> {
  if (listKey === GLOBAL_MARKUP_KEY) return GLOBAL_MARKUP_KEY;
  const p = CLIENT_MARGIN_PROVIDERS.find((x) => x.key === listKey)!;
  const rows = await (await import("@/server/quotes/service")).loadMarkupRows();
  const live = (k: string) => rows.some((r) => r.orgId === null && !r.clearedAt && r.provider === k);
  const svc = serviceMarkupKey(p.adapter, p.mode);
  if (live(svc)) return svc;
  if (live(p.adapter)) return p.adapter;
  return p.adapter.startsWith("delhivery_") ? p.adapter : svc;
}

/** Write a list's margins as the provider defaults (only what differs). */
async function writeDefaults(margins: ListMargins, actorUserId: string) {
  // "*" first: a courier without its own default inherits it, so the others are compared after it is set
  if ((await currentDefaults())[GLOBAL_MARKUP_KEY] !== margins[GLOBAL_MARKUP_KEY]) await setMarkup(GLOBAL_MARKUP_KEY, null, margins[GLOBAL_MARKUP_KEY], actorUserId);
  const now = await currentDefaults();
  for (const { key } of LIST_KEYS) if (key !== GLOBAL_MARKUP_KEY && now[key] !== margins[key]) await setMarkup(await defaultRuleKey(key), null, margins[key], actorUserId);
  // Rate Charts of accounts on the defaults are rebuilt from the new margins
  const db = await getDb();
  await db.delete(schema.orgSettings).where(eq(schema.orgSettings.key, "price_list_cache"));
}

/** Accounts linked to a list (org setting "price_list"). */
async function linkedOrgs(listId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.orgSettings.orgId, value: schema.orgSettings.value }).from(schema.orgSettings).where(eq(schema.orgSettings.key, "price_list"));
  return rows.filter((r) => (r.value as { id?: string } | null)?.id === listId).map((r) => r.orgId);
}

/** An account's own margins as a list would be, or null when it has none. */
async function ownMargins(orgId: string): Promise<Record<string, number>> {
  const db = await getDb();
  const own = await db.select().from(schema.markupRules).where(and(eq(schema.markupRules.orgId, orgId), isNull(schema.markupRules.clearedAt)));
  const out: Record<string, number> = {};
  for (const r of own.sort((a, b) => a.version - b.version)) out[r.provider] = r.bps;
  return out;
}
/**
 * Same prices as the list? A courier partner added after the list was saved (Ekart Direct, QuickPost 2026-12-13) has no
 * margin of its own in the list or on the account: both then use their "*" (all other couriers), exactly as booking does.
 */
const sameAs = (own: Record<string, number>, m: ListMargins) => own[GLOBAL_MARKUP_KEY] != null
  && [...new Set([...LIST_KEYS.map((k) => k.key), ...Object.keys(own)])].every((key) => (own[key] ?? own[GLOBAL_MARKUP_KEY]) === (m[key] ?? m[GLOBAL_MARKUP_KEY]));

/** Copy a list into an account's own margins (every key; other own keys cleared so nothing older wins). */
async function applyToOrg(orgId: string, margins: ListMargins, actorUserId: string) {
  const own = await ownMargins(orgId);
  const stale = Object.keys(own).filter((k) => !(k in margins));
  return saveClientMargins(orgId, [...Object.entries(margins).map(([key, bps]) => ({ key, bps })), ...stale.map((key) => ({ key, bps: null }))], actorUserId);
}

export async function createPriceList(name: string, margins: Record<string, unknown>, actorUserId: string, kind: ListKind = "zone") {
  const n = name.trim().slice(0, 60);
  if (!n) throw new Error("Give the price list a name");
  const m = cleanMargins(margins);
  await priceLists(); // the default list exists first
  const db = await getDb();
  const id = newId("pl");
  await db.insert(schema.priceLists).values({ id, name: n, margins: m, kind: kind === "flat" ? "flat" : "zone", createdBy: actorUserId });
  await audit({ actorUserId, actorKind: "staff", action: "price_list.created", targetType: "price_list", targetId: id, details: { name: n, margins: m, kind } });
  return id;
}

/**
 * Save a list's name and margins. Default list → the provider defaults change too. Accounts on the list whose margins
 * are still the list's old ones get the new ones; accounts changed by hand keep theirs (and are told apart in the reply).
 */
export async function savePriceList(id: string, name: string, margins: Record<string, unknown>, actorUserId: string) {
  const l = await getList(id);
  const n = name.trim().slice(0, 60) || l.name;
  const m = cleanMargins(margins);
  const db = await getDb();
  await db.update(schema.priceLists).set({ name: n, margins: m, version: l.version + 1, updatedAt: new Date() }).where(eq(schema.priceLists.id, id));
  let updated = 0; const kept: string[] = [];
  // Default list (owner 2026-12-18: "Gold" default must be editable): its % become the provider defaults, so every
  // account following the defaults, the calculators, booking and the default PDF use the new rates straight away.
  if (l.isDefault && LIST_KEYS.some(({ key }) => m[key] !== l.margins[key])) {
    await writeDefaults(m, actorUserId);
    updated = await defaultFollowerCount();
  }
  for (const orgId of await linkedOrgs(id)) {
    if (l.isDefault) continue; // accounts on the default list have no own margins: they follow the defaults already
    if (!sameAs(await ownMargins(orgId), l.margins)) { kept.push(orgId); continue; }
    await applyToOrg(orgId, m, actorUserId);
    await (await import("@/server/couriers")).saveOrgSetting(orgId, "price_list_cache", {});
    // Flat plan accounts book at their Rate Chart's Flat rates: rebuild it now, not on the next visit
    if (l.kind === "flat") await rebuildFlatChart(orgId);
    updated++;
  }
  await audit({ actorUserId, actorKind: "staff", action: "price_list.saved", targetType: "price_list", targetId: id, details: { name: n, old: l.margins, margins: m, isDefault: l.isDefault, accountsUpdated: updated, accountsKeptOwn: kept } });
  return { updated, kept: kept.length };
}

/** How many accounts follow the provider defaults (no own margins). */
async function defaultFollowerCount(): Promise<number> {
  const db = await getDb();
  const orgs = await db.select({ id: schema.orgs.id }).from(schema.orgs);
  const own = new Set((await db.select({ orgId: schema.markupRules.orgId }).from(schema.markupRules).where(isNull(schema.markupRules.clearedAt))).map((r) => r.orgId));
  return orgs.filter((o) => !own.has(o.id)).length;
}

/** Make a list the default for every account without own margins (and the calculators, booking and rate PDF). */
export async function setDefaultPriceList(id: string, actorUserId: string) {
  const l = await getList(id);
  if (l.isDefault) return;
  if (l.kind === "flat") throw new Error("A Flat rate plan cannot be the default — activate it on accounts or links instead");
  const old = await defaultPriceList();
  const pinned = await pinDefaultFollowers(old, actorUserId);
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.update(schema.priceLists).set({ isDefault: false, updatedAt: new Date() }).where(eq(schema.priceLists.id, old.id));
    await tx.update(schema.priceLists).set({ isDefault: true, updatedAt: new Date() }).where(eq(schema.priceLists.id, id));
  });
  await writeDefaults(l.margins, actorUserId);
  await audit({ actorUserId, actorKind: "staff", action: "price_list.default_set", targetType: "price_list", targetId: id, details: { name: l.name, margins: l.margins, previous: { id: old.id, name: old.name, margins: old.margins }, existingAccountsKeptOnPrevious: pinned } });
  return { pinned };
}

/**
 * Before the default changes: every existing account with no own margins (it follows the defaults) gets the old
 * default list's margins as its own and is linked to that list — so its prices do not change. One bulk write.
 */
async function pinDefaultFollowers(old: PriceList, actorUserId: string): Promise<number> {
  const db = await getDb();
  const orgs = await db.select({ id: schema.orgs.id }).from(schema.orgs);
  const live = await db.select({ orgId: schema.markupRules.orgId }).from(schema.markupRules).where(isNull(schema.markupRules.clearedAt));
  const withOwn = new Set(live.map((r) => r.orgId).filter(Boolean));
  const followers = orgs.map((o) => o.id).filter((id) => !withOwn.has(id));
  if (!followers.length) return 0;
  const all = await db.select({ orgId: schema.markupRules.orgId, provider: schema.markupRules.provider, version: schema.markupRules.version }).from(schema.markupRules);
  const maxV = new Map<string, number>();
  for (const r of all) if (r.orgId) { const k = `${r.orgId}|${r.provider}`; maxV.set(k, Math.max(maxV.get(k) ?? 0, r.version)); }
  const now = new Date(), at = now.toISOString();
  const rules = followers.flatMap((orgId) => LIST_KEYS.map(({ key }) => ({
    id: newId("mk"), provider: key, orgId, bps: old.margins[key], version: (maxV.get(`${orgId}|${key}`) ?? 0) + 1, effectiveFrom: now, createdBy: `price_list:${old.id}`,
  })));
  for (let i = 0; i < rules.length; i += 500) await db.insert(schema.markupRules).values(rules.slice(i, i + 500));
  const settings = followers.map((orgId) => ({ orgId, key: "price_list", value: { id: old.id, at, by: actorUserId, pinned: true }, updatedBy: actorUserId }));
  for (let i = 0; i < settings.length; i += 500) {
    await db.insert(schema.orgSettings).values(settings.slice(i, i + 500))
      .onConflictDoUpdate({ target: [schema.orgSettings.orgId, schema.orgSettings.key], set: { value: sql`excluded.value`, updatedBy: actorUserId, updatedAt: now } });
  }
  await audit({ actorUserId, actorKind: "staff", action: "price_list.existing_accounts_pinned", targetType: "price_list", targetId: old.id, details: { name: old.name, margins: old.margins, accounts: followers.length } });
  return followers.length;
}

/** Delete (archive) a list. The default list cannot be deleted. Accounts on it keep their margins. */
export async function deletePriceList(id: string, actorUserId: string) {
  const l = await getList(id);
  if (l.isDefault) throw new Error("The default price list cannot be deleted — make another list the default first");
  const db = await getDb();
  await db.update(schema.priceLists).set({ archivedAt: new Date() }).where(eq(schema.priceLists.id, id));
  const orgs = await linkedOrgs(id);
  for (const orgId of orgs) await (await import("@/server/couriers")).saveOrgSetting(orgId, "price_list", { id: null, was: id, at: new Date().toISOString(), by: actorUserId }, actorUserId);
  await audit({ actorUserId, actorKind: "staff", action: "price_list.deleted", targetType: "price_list", targetId: id, details: { name: l.name, margins: l.margins, accountsKeepTheirMargins: orgs } });
}

/**
 * Activate a list on one account. The default list = the account's own margins are cleared (it follows the
 * defaults); any other list = its margins become the account's own margins.
 * A Flat list also switches the Flat plan on (default zone mix, Forward + RTO plan off) and builds the Rate Chart now,
 * so bookings pay the Flat rates its PDF shows. A zone-wise list switches off a Flat plan that came from a Flat list;
 * a Flat plan switched on by hand (Rate Studio) and the Forward + RTO plan are untouched.
 */
export async function activatePriceList(orgId: string, id: string, actorUserId: string) {
  const l = await getList(id);
  const changed = l.isDefault
    ? await saveClientMargins(orgId, Object.keys(await ownMargins(orgId)).map((key) => ({ key, bps: null })), actorUserId)
    : await applyToOrg(orgId, l.margins, actorUserId);
  const { orgSetting, saveOrgSetting } = await import("@/server/couriers");
  const at = new Date().toISOString();
  await saveOrgSetting(orgId, "price_list", { id, at, by: actorUserId }, actorUserId);
  const fp = await orgSetting<{ enabled?: boolean; listId?: string }>(orgId, "flat_plan");
  if (l.kind === "flat") {
    await saveOrgSetting(orgId, "flat_plan", { enabled: true, at, listId: l.id, mix: "default" }, actorUserId);
    if ((await orgSetting<{ enabled?: boolean }>(orgId, "rto_cover"))?.enabled) await saveOrgSetting(orgId, "rto_cover", { enabled: false, at }, actorUserId);
  } else if (fp?.enabled && fp.listId) {
    await saveOrgSetting(orgId, "flat_plan", { enabled: false, at }, actorUserId);
  }
  await saveOrgSetting(orgId, "price_list_cache", {});
  if (l.kind === "flat") await rebuildFlatChart(orgId);
  await audit({ actorUserId, actorKind: "staff", orgId, action: "price_list.activated", targetType: "price_list", targetId: id, details: { name: l.name, kind: l.kind, margins: l.margins, isDefault: l.isDefault, changed } });
  return { name: l.name, kind: l.kind, changed };
}

/** Build the account's B2C Rate Chart now (its Flat rates are what a Flat plan account books at). Errors are logged. */
async function rebuildFlatChart(orgId: string) {
  const r = await (await import("@/server/price-list")).priceList(orgId, true, "B2C").catch((e: Error) => ({ error: e.message }));
  if ("error" in r) console.error("[price-lists] flat chart", orgId, r.error);
}

/** Which list an account is on: the list it was activated with while its margins still match, the default when it has none, else null (own margins). */
export async function accountPriceList(orgId: string): Promise<PriceList | null> {
  const lists = await priceLists();
  const own = await ownMargins(orgId);
  const { orgSetting } = await import("@/server/couriers");
  const s = await orgSetting<{ id?: string | null }>(orgId, "price_list");
  return matchList(own, s?.id, lists);
}

/** accountPriceList's rule on data already read (also used in bulk by account-rates.ts). */
export function matchList(own: Record<string, number>, linkedId: string | null | undefined, lists: PriceList[]): PriceList | null {
  const linked = linkedId ? lists.find((l) => l.id === linkedId) : undefined;
  if (linked && !linked.isDefault && sameAs(own, linked.margins)) return linked;
  if (!Object.keys(own).length) return lists.find((l) => l.isDefault) ?? null;
  return null;
}

/** Keep the default list equal to the provider defaults after a default is changed in Admin → Pricing directly. */
export async function syncDefaultListFromRules(actorUserId: string) {
  const l = await defaultPriceList();
  const m = await currentDefaults();
  if (LIST_KEYS.every(({ key }) => l.margins[key] === m[key])) return;
  const db = await getDb();
  await db.update(schema.priceLists).set({ margins: m, version: l.version + 1, updatedAt: new Date() }).where(eq(schema.priceLists.id, l.id));
  await audit({ actorUserId, actorKind: "staff", action: "price_list.synced_from_defaults", targetType: "price_list", targetId: l.id, details: { old: l.margins, margins: m } });
}

/** How many accounts are on each list (for the Admin → Pricing table). */
export async function listAccountCounts(): Promise<Record<string, number>> {
  const db = await getDb();
  const rows = await db.select({ value: schema.orgSettings.value }).from(schema.orgSettings).where(eq(schema.orgSettings.key, "price_list"));
  const out: Record<string, number> = {};
  for (const r of rows) { const id = (r.value as { id?: string } | null)?.id; if (id) out[id] = (out[id] ?? 0) + 1; }
  return out;
}
