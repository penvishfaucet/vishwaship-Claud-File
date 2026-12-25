import "server-only";
import { type SQL, and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { createCustomerRateLink, listCustomerRateLinks } from "@/server/customer-rate-links";
import { getDb, schema } from "@/server/db/client";
import { accountRates } from "@/server/pricing/account-rates";
import { priceLists } from "@/server/pricing/price-lists";
import type { RatePlanOption } from "@/server/pricing/rate-plan-picker";
import { SIGNUP_LINK, type SignupLink } from "@/server/signup-link";
import { grantedKyc, myAccess, openableOrgs, ownedOrgs } from "./access";
import { type Actor, S360Error, isMgr, namesOf, salesPeople } from "./core";

/**
 * Sales360 → Customers & plan links (owner 2026-12-26). Every salesman (switch "Make rate links", on by default) makes a
 * customer's rate link at one of the owner's plans exactly as it is (no % of his own), sees only his own customers and
 * links, and sends a customer's KYC to the Admin or a manager. The owner and managers see everyone's.
 */
const O = schema.orgs;
const worker = (a: Actor) => { if (a.s360 === "finance") throw new S360Error("Finance can view reports only", "forbidden"); };

/** The plans a salesman can offer: the zone-wise lists of Admin → Pricing, default first (Gold, Gold Plus, Smart Saver). */
export async function salesPlans(): Promise<RatePlanOption[]> {
  return (await priceLists()).filter((l) => l.kind === "zone").map((l) => ({ id: l.id, name: l.name, kind: "zone" as const }));
}

// ---------------- links ----------------
export async function createPlanLink(a: Actor, v: { brand: string; origin: string; listId: string }) {
  worker(a);
  if (!(await myAccess(a)).link) throw new S360Error("The owner has not given you this authority", "forbidden");
  const brand = v.brand.trim();
  if (brand.length < 2 || brand.length > 80) throw new S360Error("Enter the customer's name (2 to 80 letters)");
  if (!/^[1-9]\d{5}$/.test(v.origin)) throw new S360Error("Enter a 6-digit pickup PIN code");
  const list = (await priceLists()).find((l) => l.id === v.listId && l.kind === "zone");
  if (!list) throw new S360Error("Choose a plan");
  const link = await createCustomerRateLink({ brand, origin: v.origin, plan: "zone", adjBps: 0, list }, a.userId);
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "customer_rate_link.created", targetType: "setting", targetId: link.id, details: { brand, origin: v.origin, plan: "zone", listId: list.id, listName: list.name, via: "sales360" } });
  return link;
}

/** Links with no account: a salesman's own, a manager's whole team (or one person). Newest first. */
export async function planLinks(a: Actor, owner?: string) {
  worker(a);
  const who = isMgr(a) ? owner || null : a.userId;
  const [all, lists] = await Promise.all([listCustomerRateLinks(), priceLists()]);
  const mine = all.filter((l) => !l.orgId && (who ? l.by === who : true));
  const [names, used] = await Promise.all([namesOf(mine.map((l) => l.by)), signupsByLink()]);
  const def = lists.find((l) => l.isDefault)?.name ?? "Default";
  return mine.map((l) => ({ id: l.id, brand: l.brand, origin: l.origin ?? "", createdAt: l.createdAt, by: l.by ? names.get(l.by) ?? "Staff" : "", signups: used.get(l.id)?.length ?? 0,
    plan: l.listId ? lists.find((x) => x.id === l.listId)?.name ?? l.listName ?? "" : def }));
}

async function signupsByLink() {
  const db = await getDb();
  const S = schema.orgSettings;
  const out = new Map<string, SignupLink[]>();
  for (const r of await db.select({ v: S.value }).from(S).where(eq(S.key, SIGNUP_LINK))) { const v = r.v as SignupLink; out.set(v.id, [...(out.get(v.id) ?? []), v]); }
  return out;
}

// ---------------- customers ----------------
/** Inside these subqueries the account is written orgs.id: a column object loses its table name in a one-table select. */
/** Whose customer an account is: its lead's salesman; without a lead, the salesman saved on the account. */
const OWNER = sql<string | null>`(case when exists (select 1 from crm_leads l where l.org_id = orgs.id)
  then (select l.assigned_to from crm_leads l where l.org_id = orgs.id order by (l.assigned_to is not null) desc, l.created_at desc limit 1) else orgs.sales_user_id end)`;
const IS_CUSTOMER = sql`exists (select 1 from users u where u.org_id = orgs.id and u.kind = 'customer')`;
const MOBILE = sql<string | null>`(select u.mobile from users u where u.org_id = orgs.id and u.kind = 'customer' order by u.created_at limit 1)`;
const PENDING_DOCS = sql<number>`(select count(*)::int from kyc_documents k where k.org_id = orgs.id and k.status = 'pending')`;
const SHIPPED = sql<number>`(select count(*)::int from shipments s where s.org_id = orgs.id and s.status not in ('cancelled', 'booking_failed'))`;
export const ACCOUNT_PAGE = 50;

export async function accounts(a: Actor, f: { q?: string; owner?: string; page?: number } = {}) {
  worker(a);
  const c: Array<SQL | undefined> = [IS_CUSTOMER];
  if (!isMgr(a)) c.push(sql`${OWNER} = ${a.userId}`);
  else if (f.owner) c.push(f.owner === "none" ? sql`${OWNER} is null` : sql`${OWNER} = ${f.owner}`);
  const q = (f.q ?? "").trim().slice(0, 60).replace(/[%_\\]/g, "");
  if (q) {
    const digits = q.replace(/\D/g, "");
    c.push(or(ilike(O.businessName, `%${q}%`), ilike(O.name, `%${q}%`), digits.length >= 4 ? sql`exists (select 1 from users u where u.org_id = orgs.id and u.kind = 'customer' and u.mobile like ${`%${digits.slice(-10)}%`})` : undefined));
  }
  const db = await getDb();
  const page = Math.max(1, Math.min(500, Math.floor(f.page || 1)));
  const [rows, [{ n }]] = await Promise.all([
    db.select({ id: O.id, name: O.businessName, contact: O.name, kyc: O.kycStatus, createdAt: O.createdAt, owner: OWNER, mobile: MOBILE, docs: PENDING_DOCS, shipments: SHIPPED })
      .from(O).where(and(...c)).orderBy(desc(O.createdAt)).limit(ACCOUNT_PAGE).offset((page - 1) * ACCOUNT_PAGE),
    db.select({ n: sql<number>`count(*)::int` }).from(O).where(and(...c)),
  ]);
  const ids = rows.map((r) => r.id);
  const S = schema.orgSettings;
  const [names, rates, open, set, lists] = await Promise.all([
    namesOf(rows.map((r) => r.owner)), accountRates(ids), openableOrgs(a, ids),
    ids.length ? db.select({ org: S.orgId, key: S.key, v: S.value }).from(S).where(and(inArray(S.orgId, ids), inArray(S.key, [SIGNUP_LINK, KYC_REQUEST]))) : Promise.resolve([]), priceLists(),
  ]);
  const get = <T,>(org: string, key: string) => set.find((x) => x.org === org && x.key === key)?.v as T | undefined;
  const sentTo = await namesOf(ids.map((i) => get<KycRequest>(i, KYC_REQUEST)?.to));
  return {
    total: Number(n), page, pages: Math.max(1, Math.ceil(Number(n) / ACCOUNT_PAGE)),
    rows: rows.map((r) => {
      const link = get<SignupLink>(r.id, SIGNUP_LINK), req = r.kyc === "approved" ? undefined : get<KycRequest>(r.id, KYC_REQUEST);
      return { ...r, name: r.name || r.contact, docs: Number(r.docs), shipments: Number(r.shipments), ownerName: r.owner ? names.get(r.owner) ?? "Staff" : "", rate: rates.get(r.id) ?? null, canOpen: open.has(r.id),
        /** The plan on the link they signed up from. */ linkPlan: link ? lists.find((l) => (link.listId ? l.id === link.listId : l.isDefault))?.name ?? null : null,
        kycSent: req ? { to: req.to === ADMIN ? "Admin" : sentTo.get(req.to) ?? "Manager", at: req.at } : null };
    }),
  };
}

/** One line per salesman (owner / managers): accounts, KYC, shipping, links and the accounts that came from the links. */
export async function salesTeam(a: Actor) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can see the team", "forbidden");
  const db = await getDb();
  const base = db.select({ owner: OWNER.as("owner"), kyc: O.kycStatus, shipped: sql<boolean>`exists (select 1 from shipments s where s.org_id = orgs.id and s.status not in ('cancelled', 'booking_failed'))`.as("shipped") }).from(O).where(IS_CUSTOMER).as("b");
  const [rows, people, links, used] = await Promise.all([
    db.select({ owner: base.owner, n: sql<number>`count(*)::int`, kyc: sql<number>`count(*) filter (where ${base.kyc} = 'approved')::int`, shipping: sql<number>`count(*) filter (where ${base.shipped})::int` }).from(base).groupBy(base.owner),
    salesPeople(), listCustomerRateLinks(), signupsByLink(),
  ]);
  const signups = [...used.values()].flat();
  // someone who left keeps a line while accounts are still in their name
  const left = rows.map((r) => r.owner).filter((x): x is string => !!x && !people.some((p) => p.id === x));
  const names = await namesOf(left);
  const line = (id: string | null, name: string, role: string) => {
    const r = rows.find((x) => x.owner === id);
    return { id, name, role, accounts: Number(r?.n ?? 0), kyc: Number(r?.kyc ?? 0), shipping: Number(r?.shipping ?? 0),
      links: id ? links.filter((l) => !l.orgId && l.by === id).length : 0, fromLinks: id ? signups.filter((s) => s.by === id).length : 0 };
  };
  return [
    ...people.map((p) => line(p.id, p.name, p.role === "owner" ? "Owner" : p.isManager ? "Sales manager" : "Salesman")),
    ...left.map((id) => line(id, names.get(id) ?? "Staff", "Not in the team now")),
    line(null, "No salesman", ""),
  ].filter((t) => t.role === "Salesman" || t.role === "Sales manager" || t.accounts || t.links).sort((x, y) => Number(!x.id) - Number(!y.id) || y.accounts - x.accounts || y.links - x.links);
}

// ---------------- KYC to Admin / manager ----------------
export const KYC_REQUEST = "kyc_request", ADMIN = "admin";
export type KycRequest = { to: string; by: string; at: string };

/** Managers who may approve KYC (their staff role or the owner's KYC switch). The Admin is always possible. */
export async function kycManagers(a: Actor) {
  const [people, granted] = await Promise.all([salesPeople(), grantedKyc()]);
  return people.filter((p) => p.role !== "owner" && p.isManager && p.id !== a.userId && (can(p.role as Actor["role"], "kyc.review") || granted.has(p.id))).map((p) => ({ id: p.id, name: p.name }));
}

export async function sendKyc(a: Actor, orgId: string, to: string) {
  worker(a);
  const db = await getDb();
  const [o] = (await ownedOrgs(a, [orgId])).has(orgId) ? await db.select({ name: O.businessName, contact: O.name, kyc: O.kycStatus, docs: PENDING_DOCS }).from(O).where(eq(O.id, orgId)) : [];
  if (!o) throw new S360Error("Customer not found", "not_found");
  if (o.kyc === "approved") throw new S360Error("KYC is already approved", "conflict");
  if (!Number(o.docs)) throw new S360Error("No KYC document is waiting. Ask the customer to upload PAN, Aadhaar and cancelled cheque in their portal first.");
  const mgr = to === ADMIN ? null : (await kycManagers(a)).find((m) => m.id === to);
  if (to !== ADMIN && !mgr) throw new S360Error("Choose the Admin or a manager who can approve KYC");
  const value: KycRequest = { to, by: a.userId, at: new Date().toISOString() };
  await (await import("@/server/couriers")).saveOrgSetting(orgId, KYC_REQUEST, value, a.userId);
  await audit({ actorUserId: a.userId, actorKind: "staff", orgId, action: "kyc.sent_for_approval", details: { to } });
  const me = (await namesOf([a.userId])).get(a.userId) ?? "Sales", name = o.name || o.contact;
  const { staffAlert } = await import("@/server/payments/recharge");
  await staffAlert("kyc", `KYC to approve: ${name} (sent by ${me}${mgr ? ` to ${mgr.name}` : ""})`, `/admin/sales360/customer/${orgId}/?tab=kyc`, mgr ? "kyc.review" : "staff.manage").catch((e) => console.error("[s360 kyc alert]", (e as Error).message));
  return `KYC of ${name} sent to ${mgr?.name ?? "the Admin"}.`;
}

/** KYC waiting for this person: the owner sees every request, a manager those sent to them. */
export async function kycWaitingFor(a: Actor) {
  if (!isMgr(a)) return [];
  const db = await getDb();
  const S = schema.orgSettings;
  const rows = await db.select({ id: O.id, name: O.businessName, contact: O.name, v: S.value, docs: PENDING_DOCS }).from(S).innerJoin(O, eq(O.id, S.orgId))
    .where(and(eq(S.key, KYC_REQUEST), sql`${O.kycStatus} <> 'approved'`, a.s360 === "owner" ? undefined : sql`${S.value}->>'to' = ${a.userId}`));
  // a request ends when no document is waiting (rejected or changes asked): the salesman sends it again after the new upload
  const open = rows.filter((r) => Number(r.docs) > 0).map((r) => ({ id: r.id, name: r.name || r.contact, ...(r.v as KycRequest) }));
  const names = await namesOf(open.flatMap((r) => [r.by, r.to]));
  return open.map((r) => ({ id: r.id, name: r.name, by: names.get(r.by) ?? "Staff", to: r.to === ADMIN ? "Admin" : names.get(r.to) ?? "Manager", at: r.at })).sort((x, y) => x.at.localeCompare(y.at));
}
