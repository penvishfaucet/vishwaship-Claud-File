import "server-only";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { istShort } from "@/lib/crm";
import { callLine, callListOf } from "@/lib/sales360-calls";
import { OPEN_STAGES, QUALITIES, leadRef, qualityLabel, stageLabel } from "@/lib/sales360";
import { businessLabel, channelLabel, shipLabel } from "@/lib/sales360-class";
import { inCadence, stepLabel } from "@/lib/sales360-cadence";
import type { AccountRate } from "@/lib/account-rate";
import { accountRates } from "@/server/pricing/account-rates";
import { type Actor, type Lead, canSeeLead } from "./core";
import { links, ordersText } from "./view";

/** One compact card in the Lead Workspace (owner 2026-12-11). Account facts are read from real records only. */
export type WorkCard = {
  id: string; ref: string; name: string; company: string; mobile: string; tel: string; wa: string; stage: string; stageLabel: string;
  business: string; channel: string; ship: string; priority: string; priorityLabel: string; priorityTone: string; volume: string;
  last: string; lastAt: string; next: string; nextAt: string | null; overdue: boolean; owner: string; canWork: boolean; closeReason: string | null;
  /** Assignment + contact plan (owner 2026-12-14): Msg 3/5 · Call 2/5, the next step and when it is due. */
  ownerId: string; inPlan: boolean; msgs: number; calls: number; planNext: string; planNextKey: string; planDue: string; planOverdue: boolean;
  /** Call list + "Not called yet · lead came 3 days ago" (sales360-calls.ts); empty for customers and closed leads. */ callList: string; callLine: string;
  account: null | {
    id: string; registered: boolean; kyc: string; activated: boolean; recharged: boolean; firstRecharge: number | null; rechargeCount: number;
    rechargeTotal: number; lastRecharge: string; shipments: number; commission: number; beneficiary: string; /** Active rates badge; only for people who may open the customer. */ rate: Pick<AccountRate, "kind" | "label" | "extras"> | null; convertedAt: string; /** This person may open the customer profile (owner, or given the authority). */ canOpen: boolean;
  };
};

const isOpen = (s: string) => (OPEN_STAGES as string[]).includes(s);

export async function workCards(a: Actor, rows: Lead[], names: Map<string, string>, intro: string, now = new Date()): Promise<WorkCard[]> {
  const db = await getDb();
  const orgIds = [...new Set(rows.map((r) => r.orgId).filter(Boolean) as string[])];
  const R = schema.recharges, O = schema.orgs, C = schema.salesCommissions, S = schema.shipments;
  const [orgs, rech, comm, ship] = orgIds.length ? await Promise.all([
    db.select({ id: O.id, kyc: O.kycStatus, salesUserId: O.salesUserId }).from(O).where(inArray(O.id, orgIds)),
    db.select({ org: R.orgId, n: sql<number>`count(*)::int`, paise: sql<number>`sum(${R.amountPaise})::bigint`, last: sql<Date | null>`max(coalesce(${R.paidAt}, ${R.createdAt}))` })
      .from(R).where(and(inArray(R.orgId, orgIds), eq(R.status, "credited"), ne(R.method, "demo"))).groupBy(R.orgId),
    db.select({ org: C.orgId, paise: sql<number>`sum(${C.amountPaise})::bigint` }).from(C).where(and(inArray(C.orgId, orgIds), ne(C.status, "void"))).groupBy(C.orgId),
    db.select({ org: S.orgId, n: sql<number>`count(*)::int` }).from(S).where(and(inArray(S.orgId, orgIds), sql`${S.status} not in ('cancelled', 'booking_failed')`)).groupBy(S.orgId),
  ]) : [[], [], [], []];
  const canOpen = await (await import("./access")).openableOrgs(a, orgs.map((o) => o.id));
  const rates = await accountRates([...canOpen]);
  const benef = await (await import("./core")).namesOf(orgs.map((o) => o.salesUserId));
  return rows.map((l) => {
    const o = l.orgId ? orgs.find((x) => x.id === l.orgId) : undefined;
    const r = o ? rech.find((x) => x.org === o.id) : undefined;
    const due = l.nextFollowUpAt;
    const q = QUALITIES.find((x) => x.key === l.quality);
    return {
      id: l.id, ref: leadRef(l.leadNo), name: l.name, company: l.company ?? "", mobile: l.mobile ?? "", ...links(l, intro), stage: l.stage, stageLabel: stageLabel(l.stage),
      business: businessLabel(l.businessType), channel: channelLabel(l.sellChannel), ship: l.segment ? shipLabel(l.segment) : "Not specified",
      priority: q && q.key !== "unrated" ? q.key : "", priorityLabel: q && q.key !== "unrated" ? qualityLabel(q.key) : "", priorityTone: q?.tone ?? "grey",
      volume: ordersText(l), last: (l.lastNote ?? "").slice(0, 140), lastAt: l.lastActivityAt ? istShort(l.lastActivityAt) : "",
      next: due ? istShort(due) : "", nextAt: due ? due.toISOString() : null, overdue: !!due && due < now && l.stage !== "closed",
      ownerId: l.assignedTo ?? "", inPlan: !!l.cadenceStartAt && inCadence(l.stage), msgs: Math.min(5, l.waSteps), calls: Math.min(5, l.callAttempts),
      planNext: stepLabel(l.cadenceNext), planNextKey: l.cadenceNext ?? "", planDue: l.cadenceNextAt ? istShort(l.cadenceNextAt) : "", planOverdue: !!l.cadenceNextAt && l.cadenceNextAt <= now,
      callList: isOpen(l.stage) ? callListOf(l) : "", callLine: isOpen(l.stage) ? callLine(l, now) : "",
      owner: l.assignedTo ? names.get(l.assignedTo) ?? "Staff" : "Unassigned", canWork: a.s360 !== "finance" && canSeeLead(a, l), closeReason: l.stage === "closed" ? l.lostReason : null,
      account: o ? {
        id: o.id, registered: true, kyc: o.kyc, activated: o.kyc === "approved", recharged: !!r, firstRecharge: l.firstRechargePaise ? l.firstRechargePaise / 100 : null,
        rechargeCount: Number(r?.n ?? 0), rechargeTotal: Number(r?.paise ?? 0) / 100, lastRecharge: r?.last ? istShort(new Date(r.last)) : "",
        shipments: Number(ship.find((x) => x.org === o.id)?.n ?? 0), commission: Number(comm.find((x) => x.org === o.id)?.paise ?? 0) / 100,
        beneficiary: o.salesUserId ? benef.get(o.salesUserId) ?? "Staff" : "None", convertedAt: l.convertedAt ? istShort(l.convertedAt) : "", canOpen: canOpen.has(o.id), rate: rates.get(o.id) ?? null,
      } : null,
    };
  });
}
