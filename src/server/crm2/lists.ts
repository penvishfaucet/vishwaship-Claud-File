import "server-only";
import { type SQL, and, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { OPEN_STAGES } from "@/lib/sales360";
import { type Crm2Settings, RESULT_GROUP, istDayStart } from "@/lib/crm2";
import { type Actor, isMgr } from "@/server/sales360/core";
import { crm2Settings } from "./settings";
import { SHOWN } from "@/server/crm/shown";

/** Ready lists of Sales360 (spec §27). Every counter opens the list it was counted from: both use listWhere(). */
export const LISTS = [
  { key: "unassigned", label: "Unassigned", group: "Leads", mgr: true }, { key: "new", label: "New", group: "Leads" }, { key: "contacted", label: "Contacted", group: "Leads" },
  { key: "potential", label: "Potential", group: "Leads" }, { key: "hot", label: "Hot", group: "Leads" }, { key: "warm", label: "Warm", group: "Leads" }, { key: "cold", label: "Cold", group: "Leads" },
  { key: "review", label: "Cold – review required", group: "Leads" },
  { key: "not_answered", label: "Not answered", group: "Calls" }, { key: "busy", label: "Busy", group: "Calls" }, { key: "switched_off", label: "Switched off", group: "Calls" },
  { key: "not_reachable", label: "Not reachable", group: "Calls" }, { key: "reattempt", label: "Re-attempt", group: "Calls" }, { key: "try1", label: "1st attempt", group: "Calls" },
  { key: "try2", label: "2nd attempt", group: "Calls" }, { key: "try3", label: "3rd attempt", group: "Calls" }, { key: "try4", label: "4+ attempts", group: "Calls" }, { key: "callback", label: "Callback requested", group: "Calls" },
  { key: "today", label: "Today's follow-ups", group: "Follow-ups" }, { key: "overdue", label: "Overdue", group: "Follow-ups" }, { key: "no_next", label: "No next action", group: "Follow-ups" },
  { key: "account_pending", label: "Account creation pending", group: "Customers" }, { key: "account_created", label: "Account created", group: "Customers" }, { key: "kyc_pending", label: "KYC pending", group: "Customers" },
  { key: "kyc_review", label: "KYC approval pending", group: "Customers" }, { key: "recharge_pending", label: "Recharge pending", group: "Customers" }, { key: "converted", label: "Converted", group: "Customers" },
  { key: "first_booking", label: "Recharged – booking pending", group: "Customers" }, { key: "active", label: "Active customers", group: "Customers" }, { key: "inactive", label: "Inactive customers", group: "Customers" },
  { key: "newly_active", label: "Newly activated", group: "Customers" }, { key: "quiet7", label: "No shipment 7 days", group: "Customers" }, { key: "quiet30", label: "No shipment 30 days", group: "Customers" }, { key: "quiet60", label: "No shipment 60 days", group: "Customers" },
  { key: "not_interested", label: "Not interested", group: "Closed" }, { key: "junk", label: "Junk", group: "Closed" }, { key: "dnc", label: "Do not contact", group: "Closed" },
  // alerts (Sales control)
  { key: "late_unassigned", label: "Unassigned too long", group: "Alerts", mgr: true }, { key: "late_kyc", label: "Registered, KYC not done", group: "Alerts", mgr: true },
  { key: "late_recharge", label: "KYC approved, no recharge", group: "Alerts", mgr: true }, { key: "late_booking", label: "Recharged, no booking", group: "Alerts", mgr: true },
  { key: "left_staff", label: "Owner no longer active", group: "Alerts", mgr: true }, { key: "late_first", label: "First response overdue", group: "Alerts", mgr: true },
] as const;
export type ListKey = (typeof LISTS)[number]["key"];
export const isList = (k: unknown): k is ListKey => LISTS.some((l) => l.key === k);
export const listLabel = (k: string) => LISTS.find((l) => l.key === k)?.label ?? k;

const L = schema.crmLeads;
const JUNK = ["junk", "invalid", "duplicate", "other"];
export function listWhere(key: string | undefined, s: Crm2Settings, now = new Date()): SQL | undefined {
  if (!isList(key)) return undefined;
  const open = inArray(L.stage, OPEN_STAGES), alive = ne(L.stage, "closed");
  const today = istDayStart(now), tomorrow = istDayStart(now, 1);
  const ago = (hours: number) => new Date(now.getTime() - hours * 3600_000);
  const life = (...k: string[]) => inArray(L.life, k);
  const last = (g: string) => and(alive, inArray(L.lastCallResult, RESULT_GROUP[g]));
  const quiet = (d: number) => and(life("active", "reactivated", "inactive"), lte(L.lastShipmentAt, ago(d * 24)));
  switch (key) {
    case "unassigned": return and(isNull(L.assignedTo), alive);
    case "new": return life("new");
    case "contacted": return life("contacted");
    case "potential": return life("potential");
    case "hot": case "cold": return and(open, eq(L.quality, key));
    case "warm": return and(open, inArray(L.quality, ["warm", "potential"]));
    case "review": return and(alive, isNotNull(L.reviewAt));
    case "not_answered": case "busy": case "switched_off": case "not_reachable": return last(key);
    case "reattempt": return and(alive, eq(L.nextAction, "reattempt"));
    case "try1": case "try2": case "try3": return and(alive, eq(L.nextAction, "reattempt"), eq(L.naStreak, Number(key.slice(3))));
    case "try4": return and(alive, gte(L.naStreak, 4));
    case "callback": return and(alive, eq(L.nextAction, "callback"));
    case "today": return and(alive, gte(L.nextFollowUpAt, today), lt(L.nextFollowUpAt, tomorrow));
    case "overdue": return and(alive, lt(L.nextFollowUpAt, now));
    case "no_next": return and(open, isNotNull(L.assignedTo), isNotNull(L.firstContactAt), isNull(L.nextFollowUpAt), isNull(L.reviewAt), sql`coalesce(${L.life}, '') <> 'kyc_review'`);
    case "account_pending": case "kyc_review": case "recharge_pending": case "first_booking": case "inactive": return life(key);
    case "account_created": return and(alive, isNotNull(L.orgId));
    case "kyc_pending": return life("kyc_pending", "kyc_fix");
    case "converted": return eq(L.stage, "converted");
    case "active": return life("active", "reactivated");
    case "newly_active": return and(life("active"), gte(L.firstShipmentAt, ago(14 * 24)));
    case "quiet7": return quiet(7);
    case "quiet30": return quiet(30);
    case "quiet60": return quiet(60);
    case "not_interested": case "dnc": return and(eq(L.stage, "closed"), eq(L.lostReason, key));
    case "junk": return and(eq(L.stage, "closed"), or(isNull(L.lostReason), inArray(L.lostReason, JUNK)));
    case "late_unassigned": return and(isNull(L.assignedTo), alive, lte(L.createdAt, new Date(now.getTime() - s.alerts.unassignedMinutes * 60_000)));
    case "late_kyc": return and(life("kyc_pending", "kyc_fix"), lte(L.lifeAt, ago(s.alerts.kycHours)));
    case "late_recharge": return and(life("recharge_pending"), lte(L.lifeAt, ago(s.alerts.rechargeHours)));
    case "late_booking": return and(life("first_booking"), lte(L.lifeAt, ago(s.alerts.bookingHours)));
    case "left_staff": return and(alive, isNotNull(L.assignedTo), sql`exists (select 1 from users u where u.id = ${L.assignedTo} and u.active = false)`);
    case "late_first": return and(open, isNull(L.firstContactAt), isNotNull(L.slaDueAt), lte(L.slaDueAt, now));
  }
}

/** How many leads are in each list, for the person's own leads (managers: everyone's, or one person's). */
export async function listCounts(a: Actor, opts: { userId?: string; keys?: readonly string[]; s?: Crm2Settings } = {}, now = new Date()): Promise<Record<string, number>> {
  const s = opts.s ?? (await crm2Settings());
  const keys = LISTS.filter((l) => (isMgr(a) || !("mgr" in l)) && (!opts.keys || opts.keys.includes(l.key))).map((l) => l.key);
  const scope = isMgr(a) ? (opts.userId ? eq(L.assignedTo, opts.userId) : undefined) : eq(L.assignedTo, a.userId);
  const db = await getDb();
  const [r] = await db.select(Object.fromEntries(keys.map((k) => [k, sql<number>`count(*) filter (where ${listWhere(k, s, now)})::int`]))).from(L).where(and(SHOWN, scope));
  return Object.fromEntries(keys.map((k) => [k, Number((r as Record<string, unknown>)[k] ?? 0)]));
}
