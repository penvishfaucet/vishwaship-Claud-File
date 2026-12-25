import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { audit } from "@/server/audit";
import { type Permission, type StaffRole, can } from "@/server/auth/rbac";
import { getDb, schema } from "@/server/db/client";
import { ACCESS_KEYS, type AccessKey, type Grant, NO_GRANT, cleanGrant } from "@/lib/sales360-access";
import { type Actor, S360Error, isMgr, s360Role, salesPeople } from "./core";

/**
 * Who may open and change a customer's account from Sales360 (owner 2026-12-15).
 *  - owner: everything, every customer;
 *  - a staff role that already has the permission in Admin (e.g. finance → wallet) keeps it here;
 *  - rate links: every salesman, unless the owner switched it off for that person;
 *  - anyone else: only what the owner switched on for that person, and (unless they are a sales manager) only for
 *    customers whose lead is theirs. After a lead is transferred the old salesman loses the account at once.
 */
export const ACCESS_SETTING = "sales360_customer_access";
const ROLE_PERM: Record<AccessKey, Permission> = { profile: "customers.read", link: "pricing.write", plan: "pricing.write", pricing: "pricing.write", wallet: "finance.adjust", kyc: "kyc.review" };

async function allGrants(): Promise<Record<string, Grant>> {
  const { getSetting } = await import("@/server/quotes/service");
  const v = (await getSetting<Record<string, Partial<Grant>> | null>(ACCESS_SETTING, null)).value ?? {};
  return Object.fromEntries(Object.entries(v).map(([k, g]) => [k, cleanGrant(g)]));
}

/** The switches of everyone on the sales team except the owner (owner's screen). */
export async function accessTable(a: Actor) {
  if (a.s360 !== "owner") throw new S360Error("Only the owner can see this", "forbidden");
  const [people, g] = await Promise.all([salesPeople(), allGrants()]);
  return people.filter((p) => p.role !== "owner").map((p) => ({ id: p.id, name: p.name, manager: p.isManager, grant: g[p.id] ?? NO_GRANT,
    /** Rights this person already has from the staff role in Admin → Staff; the switches cannot take them away. */
    role: ACCESS_KEYS.filter((k) => can(p.role as StaffRole, ROLE_PERM[k.key])).map((k) => k.key) }));
}

export async function setAccess(a: Actor, userId: string, v: Partial<Grant>) {
  if (a.s360 !== "owner") throw new S360Error("Only the owner can give this authority", "forbidden");
  const p = (await salesPeople()).find((x) => x.id === userId);
  if (!p || p.role === "owner") throw new S360Error("Choose someone from the sales team");
  const all = await allGrants();
  const before = all[userId] ?? NO_GRANT, next = cleanGrant(v);
  const value = { ...all, [userId]: next };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: ACCESS_SETTING, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.customer_access", targetType: "user", targetId: userId, details: { before, after: next } });
  return next;
}

export type MyAccess = Record<AccessKey, boolean> & {
  /** True when the right comes only from the owner's switch: daily limit and minimum margin apply. */ limited: Record<AccessKey, boolean>;
  walletDay: number; any: boolean;
};
export async function myAccess(a: Actor): Promise<MyAccess> {
  const g = a.s360 === "owner" ? NO_GRANT : (await allGrants())[a.userId] ?? NO_GRANT;
  const out = { limited: {} as Record<AccessKey, boolean>, walletDay: g.walletDay } as MyAccess;
  for (const { key } of ACCESS_KEYS) {
    const role = a.s360 === "owner" || can(a.role, ROLE_PERM[key]);
    out[key] = role || g[key];
    out.limited[key] = !role;
  }
  out.any = out.profile;
  return out;
}

/** Of these customers, the ones this person may open (empty without the profile right). */
export async function openableOrgs(a: Actor, orgIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(orgIds)];
  if (!ids.length) return new Set();
  const m = await myAccess(a);
  if (!m.profile) return new Set();
  // Admin → Customers already shows every customer to a role with customers.read; managers see every lead
  if (!m.limited.profile) return new Set(ids);
  return ownedOrgs(a, ids);
}

/** Of these customers, the ones this person looks after: a manager all, a salesman those whose lead is his (no switch needed). */
export async function ownedOrgs(a: Actor, ids: string[]): Promise<Set<string>> {
  if (a.s360 === "finance" || !ids.length) return new Set();
  if (isMgr(a)) return new Set(ids);
  const db = await getDb();
  const L = schema.crmLeads, O = schema.orgs;
  const leads = await db.select({ org: L.orgId, to: L.assignedTo }).from(L).where(inArray(L.orgId, ids));
  const orgs = await db.select({ id: O.id, sales: O.salesUserId }).from(O).where(inArray(O.id, ids));
  return new Set(orgs.filter((o) => {
    const mine = leads.filter((l) => l.org === o.id);
    return mine.length ? mine.some((l) => l.to === a.userId) : o.sales === a.userId;
  }).map((o) => o.id));
}

/** Throws unless this person may do `key` (or one of the keys) on this customer. Other people's customers look like they do not exist. */
export async function needAccess(a: Actor, orgId: string, key: AccessKey | AccessKey[]): Promise<MyAccess> {
  const m = await myAccess(a);
  if (![key].flat().some((k) => m[k])) throw new S360Error("The owner has not given you this authority", "forbidden");
  if (!(await openableOrgs(a, [orgId])).has(orgId)) throw new S360Error("Customer not found", "not_found");
  const db = await getDb();
  const [o] = await db.select({ id: schema.orgs.id }).from(schema.orgs).where(and(eq(schema.orgs.id, orgId)));
  if (!o) throw new S360Error("Customer not found", "not_found");
  return m;
}

/** For the existing Admin APIs (KYC upload, KYC files, rate chart PDF): does this signed-in staff person have the owner's switch for this customer? */
export async function staffHasGrant(s: { userId: string; role: StaffRole }, orgId: string, key: AccessKey | AccessKey[]): Promise<boolean> {
  const r = await s360Role(s);
  if (!r || !orgId) return false;
  try { await needAccess({ userId: s.userId, role: s.role, s360: r }, orgId, key); return true; } catch (e) { if (e instanceof S360Error) return false; throw e; }
}

/** People the owner gave the KYC switch. */
export async function grantedKyc(): Promise<Set<string>> {
  return new Set(Object.entries(await allGrants()).filter(([, g]) => g.kyc).map(([id]) => id));
}
