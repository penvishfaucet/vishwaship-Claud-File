import "server-only";
import { and, eq, gte, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { presetTime } from "@/lib/sales360";
import { type Actor, S360Error, isMgr, namesOf } from "./core";

/**
 * Sales360 → Retention (design p.20): every customer account with a sales owner (orgs.sales_user_id), how recently it
 * shipped and whether its wallet needs a recharge — all read from shipments, wallets and recharges. Next actions
 * become calendar calls for the owner.
 */
export const BUCKETS = [
  { key: "new", label: "Not shipped yet", action: "First shipment help", tone: "blue" },
  { key: "recharge", label: "Recharge due", action: "Send recharge reminder", tone: "orange" },
  { key: "active", label: "Active", action: "Account review", tone: "green" },
  { key: "inactive", label: "Inactive 15+ days", action: "Schedule call", tone: "orange" },
  { key: "dormant", label: "Dormant 45+ days", action: "Reactivation", tone: "red" },
] as const;
export type Bucket = (typeof BUCKETS)[number]["key"];
export const LOW_WALLET_PAISE = 50_000; // ₹500

/** Pure: which bucket a customer is in. */
export function bucketOf(c: { lastShipAt: Date | null; shipped30: number; walletPaise: number }, now = new Date()): Bucket {
  if (!c.lastShipAt) return "new";
  const days = (now.getTime() - c.lastShipAt.getTime()) / 86400_000;
  if (days > 45) return "dormant";
  if (days > 15) return "inactive";
  if (c.shipped30 > 0 && c.walletPaise < LOW_WALLET_PAISE) return "recharge";
  return "active";
}

export async function customers(a: Actor, owner?: string, now = new Date()) {
  if (a.s360 === "finance") throw new S360Error("Finance has no customer work queue", "forbidden");
  const db = await getDb();
  const O = schema.orgs, S = schema.shipments, W = schema.wallets, R = schema.recharges;
  const c: Array<SQL | undefined> = [isNotNull(O.salesUserId)];
  if (!isMgr(a)) c.push(eq(O.salesUserId, a.userId));
  else if (owner && owner !== "all") c.push(eq(O.salesUserId, owner));
  const orgs = await db.select({ id: O.id, name: O.businessName, contact: O.name, owner: O.salesUserId, kyc: O.kycStatus, createdAt: O.createdAt }).from(O).where(and(...c)).limit(1000);
  if (!orgs.length) return [];
  const ids = orgs.map((o) => o.id);
  const since30 = new Date(now.getTime() - 30 * 86400_000);
  const ship = await db.select({ org: S.orgId, last: sql<Date | null>`max(${S.createdAt})`, n30: sql<number>`count(*) filter (where ${S.createdAt} >= ${since30})::int` })
    .from(S).where(inArray(S.orgId, ids)).groupBy(S.orgId);
  const wal = await db.select({ org: W.orgId, paise: sql<number>`(${W.postedPaise} - ${W.reservedPaise})::bigint` }).from(W).where(inArray(W.orgId, ids));
  const rech = await db.select({ org: R.orgId, last: sql<Date | null>`max(coalesce(${R.paidAt}, ${R.createdAt}))` }).from(R)
    .where(and(inArray(R.orgId, ids), eq(R.status, "credited"), sql`${R.method} <> 'demo'`)).groupBy(R.orgId);
  const leads = await db.select({ id: schema.crmLeads.id, org: schema.crmLeads.orgId }).from(schema.crmLeads).where(inArray(schema.crmLeads.orgId, ids));
  const names = await namesOf(orgs.map((o) => o.owner));
  const order: Record<Bucket, number> = { dormant: 0, inactive: 1, recharge: 2, new: 3, active: 4 };
  return orgs.map((o) => {
    const s = ship.find((x) => x.org === o.id);
    const lastShipAt = s?.last ? new Date(s.last) : null;
    const walletPaise = Number(wal.find((x) => x.org === o.id)?.paise ?? 0);
    const r = rech.find((x) => x.org === o.id);
    const b = bucketOf({ lastShipAt, shipped30: Number(s?.n30 ?? 0), walletPaise }, now);
    return { ...o, ownerName: o.owner ? names.get(o.owner) ?? "" : "", lastShipAt, shipped30: Number(s?.n30 ?? 0), walletPaise, lastRechargeAt: r?.last ? new Date(r.last) : null,
      leadId: leads.find((l) => l.org === o.id)?.id ?? null, bucket: b, action: BUCKETS.find((x) => x.key === b)!.action };
  }).sort((x, y) => order[x.bucket] - order[y.bucket] || (x.lastShipAt?.getTime() ?? 0) - (y.lastShipAt?.getTime() ?? 0));
}

/** "Create follow-up": a call tomorrow 11 AM IST on the owner's calendar (once a week per customer). */
export async function retentionTask(a: Actor, orgId: string, now = new Date()) {
  const list = await customers(a, undefined, now);
  const c = list.find((x) => x.id === orgId);
  if (!c || !c.owner) throw new S360Error("Customer not found", "not_found");
  const db = await getDb();
  const E = schema.crmEvents;
  const title = `${c.action} — ${c.name}`.slice(0, 120);
  const [dup] = await db.select({ id: E.id }).from(E).where(and(eq(E.userId, c.owner), eq(E.title, title), eq(E.status, "planned"), gte(E.startsAt, new Date(now.getTime() - 86400_000))));
  if (dup) return { created: false };
  const { scheduleEvent } = await import("./calendar");
  const owner = c.owner === a.userId ? null : c.owner;
  const ev = { kind: "call", title, startsAt: presetTime("tomorrow", now)!, userId: owner, note: `Retention: last shipment ${c.lastShipAt ? c.lastShipAt.toISOString().slice(0, 10) : "none yet"}; wallet ₹${Math.round(c.walletPaise / 100)}` };
  // the customer's old lead may belong to someone else: then the task is made without the lead link
  await scheduleEvent(a, { ...ev, leadId: c.leadId }).catch((e) => { if (e instanceof S360Error && e.code === "not_found") return scheduleEvent(a, ev); throw e; });
  return { created: true };
}

export async function retentionBulk(a: Actor, bucket: Bucket, now = new Date()) {
  if (!isMgr(a)) throw new S360Error("Only a manager can create tasks for everyone", "forbidden");
  const list = (await customers(a, undefined, now)).filter((c) => c.bucket === bucket).slice(0, 200);
  let n = 0;
  for (const c of list) if ((await retentionTask(a, c.id, now)).created) n++;
  return n;
}
