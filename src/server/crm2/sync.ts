import "server-only";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { type Crm2Settings, type Life, LIFE_ACTION, deriveLife, intoWorkingHours, lifeLabel, nextActionLabel } from "@/lib/crm2";
import type { Lead } from "@/server/sales360/core";
import { crm2Settings } from "./settings";

/**
 * Lifecycle sync: reads the customer's real account (KYC, verified recharge, shipments) and keeps the lead's
 * lifecycle, next action and notifications right. It always works from the present records, never from the event
 * that woke it, so a late, repeated or out-of-order event gives the same answer. The row is claimed with its old
 * value (compare-and-set): two workers can never write the same change, task or notification twice.
 */
export type OrgFacts = { orgId: string; kyc: string; createdAt: Date; recharged: boolean; rechargeAt: Date | null; shipments: number; firstAt: Date | null; lastAt: Date | null };
const list = (ids: string[]) => sql.join(ids.map((x) => sql`${x}`), sql`, `);
const d = (v: unknown) => (v ? new Date(v as string) : null);

export async function orgFacts(orgIds: string[]): Promise<Map<string, OrgFacts>> {
  const ids = [...new Set(orgIds.filter(Boolean))];
  const out = new Map<string, OrgFacts>();
  if (!ids.length) return out;
  const db = await getDb();
  const r = await db.execute(sql`select o.id, o.kyc_status, o.created_at, r.at as rech_at, s.n, s.first_at, s.last_at from orgs o
    left join (select org_id, min(coalesce(paid_at, created_at)) as at from recharges where org_id in (${list(ids)}) and status = 'credited' and method <> 'demo' and amount_paise > 0 group by org_id) r on r.org_id = o.id
    left join (select org_id, count(*)::int as n, min(created_at) as first_at, max(created_at) as last_at from shipments where org_id in (${list(ids)}) and status not in ('cancelled', 'booking_failed') group by org_id) s on s.org_id = o.id
    where o.id in (${list(ids)})`);
  for (const x of r.rows as Array<Record<string, unknown>>) {
    out.set(String(x.id), { orgId: String(x.id), kyc: String(x.kyc_status), createdAt: new Date(x.created_at as string), recharged: !!x.rech_at, rechargeAt: d(x.rech_at), shipments: Number(x.n ?? 0), firstAt: d(x.first_at), lastAt: d(x.last_at) });
  }
  return out;
}

export type LifeHold = { life: Life; base: Life; by: string; at: string; reason: string };
/** Changes the team is told about: [title, category]. */
const NEWS: Partial<Record<Life, { title: string; cat: "activation" | "conversion" }>> = {
  kyc_pending: { title: "Customer created an account", cat: "activation" },
  kyc_review: { title: "KYC submitted", cat: "activation" },
  kyc_fix: { title: "KYC needs a correction", cat: "activation" },
  recharge_pending: { title: "KYC approved", cat: "activation" },
  // first_booking: told by "Customer converted" (crm-app/notify.ts) with the same next action
  active: { title: "First shipment booked 🎉", cat: "conversion" },
  inactive: { title: "Customer stopped shipping", cat: "activation" },
  reactivated: { title: "Customer is shipping again 🎉", cat: "conversion" },
};
/** Steps the Sales360 stage change already writes on the timeline. */
const LOGGED_ELSEWHERE: Life[] = ["kyc_pending", "recharge_pending"];
const PORTAL: Life[] = ["kyc_pending", "kyc_review", "kyc_fix", "recharge_pending", "first_booking", "active", "reactivated", "inactive"];

export async function syncLeads(leads: Lead[], now = new Date(), st?: Crm2Settings) {
  if (!leads.length) return 0;
  const db = await getDb();
  const s = st ?? (await crm2Settings());
  const facts = await orgFacts(leads.map((l) => l.orgId ?? ""));
  const L = schema.crmLeads;
  let changed = 0;
  let hours: Awaited<ReturnType<typeof import("@/server/crm-app/base").crmAppSettings>> | null = null;
  for (const l of leads) {
    const f = l.orgId ? facts.get(l.orgId) ?? null : null;
    const derived = deriveLife({ ...l, account: f ? { kyc: f.kyc, recharged: f.recharged, shipments: f.shipments, lastShipmentAt: f.lastAt } : null }, s, now);
    const hold = (l.lifeHold as LifeHold | null) ?? null;
    // a manual step holds only until the customer's real account (or closing the lead) says more
    const release = !!hold && derived !== hold.base && (PORTAL.includes(derived) || derived === "closed");
    const to: Life = hold && !release ? hold.life : derived;
    const ships = (f?.firstAt?.getTime() ?? 0) !== (l.firstShipmentAt?.getTime() ?? 0) || (f?.lastAt?.getTime() ?? 0) !== (l.lastShipmentAt?.getTime() ?? 0);
    const dates = ships ? { firstShipmentAt: f?.firstAt ?? null, lastShipmentAt: f?.lastAt ?? null } : {};
    if (to === l.life && !release) {
      if (ships) await db.update(L).set(dates).where(eq(L.id, l.id));
      continue;
    }
    const first = l.life === null; // the very first fill of an old lead: no task, no message
    const from = l.life as Life | null;
    const patch: Partial<typeof L.$inferInsert> = { life: to, lifeAt: now, ...dates, ...(release ? { lifeHold: null } : {}) };
    if (!first) {
      const promised = l.nextAction === "callback" && !!l.nextFollowUpAt && l.nextFollowUpAt > now; // a time the customer asked for is kept
      if (PORTAL.includes(to) && !promised) {
        // the old step's task ends here and the new step's task starts: one lead, one next action
        hours ??= await (await import("@/server/crm-app/base")).crmAppSettings();
        const at = to === "kyc_review" ? null : to === "active" || to === "reactivated" ? (s.retention ? new Date(now.getTime() + s.activeCheckDays * 86400_000) : null) : now;
        Object.assign(patch, { nextAction: LIFE_ACTION[to], nextNote: lifeLabel(to), nextFollowUpAt: at ? intoWorkingHours(at, hours, s) : null, fuFirstDueAt: null, fuReschedules: 0, reviewAt: null, naStreak: 0 });
      } else if (to === "closed") Object.assign(patch, { nextAction: null, nextNote: null, nextFollowUpAt: null, reviewAt: null });
      else if (to === "review") Object.assign(patch, { nextAction: "review", nextFollowUpAt: null });
      else if (from === "closed" || from === "review") Object.assign(patch, { nextAction: "call" });
    }
    const won = await db.update(L).set(patch).where(and(eq(L.id, l.id), from === null ? isNull(L.life) : eq(L.life, from))).returning({ id: L.id });
    if (!won.length || first) continue;
    changed++;
    if ((PORTAL.includes(to) && !LOGGED_ELSEWHERE.includes(to)) || to === "review") {
      const { addActivity } = await import("@/server/crm/leads");
      await addActivity(l.id, "status", `${lifeLabel(from, s.labels)} → ${lifeLabel(to, s.labels)}${to === "review" ? ` (${l.naStreak} calls in a row not answered – a manager decides)` : " (from the customer's account)"}`, null, { lifeFrom: from, lifeTo: to, auto: true });
    }
    // "first shipment" is said only when it is: not after a reactivated month, not for an old customer linked today
    const old = to === "active" && (from === "reactivated" || !f?.firstAt || now.getTime() - f.firstAt.getTime() > 7 * 86400_000);
    const news = old ? undefined : NEWS[to];
    if (news) await tell(l, to, news, s).catch((e) => console.error("[crm2 notify]", (e as Error).message));
  }
  return changed;
}

async function tell(l: Lead, to: Life, news: { title: string; cat: "activation" | "conversion" }, s: Crm2Settings) {
  const { notify } = await import("@/server/crm-app/notify");
  const { salesPeople } = await import("@/server/sales360/core");
  const who = l.assignedTo ? [l.assignedTo] : (await salesPeople()).filter((p) => p.isManager).map((p) => p.id);
  const next = to === "kyc_review" ? "No action needed now" : to === "active" || to === "reactivated" ? "Say thank you and check that all is well" : nextActionLabel(LIFE_ACTION[to]);
  if (to === "inactive" && !s.retention) return;
  // the key holds the step and its day: a repeated sync never tells the same news twice
  await notify(who, news.cat, news.title, `#VS-${l.leadNo} ${l.company || l.name} · Next action: ${next}`, `/crm/lead/${l.id}/`, `life:${l.id}:${to}:${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}`);
}

export async function syncLead(id: string, now = new Date()) {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id));
  return l ? syncLeads([l], now) : 0;
}

/**
 * Every 5 minutes and when Sales360 opens (at most every 20 s): all leads with a customer account. Only leads whose
 * stored step no longer matches the records are loaded in full, so this stays quick with thousands of customers.
 */
let lastRun = 0;
export async function sweepLife(now = new Date(), force = false) {
  if (!force && Date.now() - lastRun < 20_000) return { changed: 0, reopened: 0 };
  lastRun = Date.now();
  const db = await getDb();
  const L = schema.crmLeads;
  const s = await crm2Settings();
  const reopened = await reopenPaid(now);
  const slim = await db.select({ id: L.id, orgId: L.orgId, stage: L.stage, life: L.life, lifeAt: L.lifeAt, lifeHold: L.lifeHold, firstContactAt: L.firstContactAt, signupLinkAt: L.signupLinkAt, reviewAt: L.reviewAt, firstShipmentAt: L.firstShipmentAt, lastShipmentAt: L.lastShipmentAt })
    .from(L).where(or(isNotNull(L.orgId), isNull(L.life)));
  const facts = await orgFacts(slim.map((x) => x.orgId ?? ""));
  const stale = slim.filter((x) => {
    const f = x.orgId ? facts.get(x.orgId) ?? null : null;
    const to = deriveLife({ ...x, account: f ? { kyc: f.kyc, recharged: f.recharged, shipments: f.shipments, lastShipmentAt: f.lastAt } : null }, s, now);
    return (x.lifeHold ? (x.lifeHold as LifeHold).base !== to : x.life !== to) || (f?.lastAt?.getTime() ?? 0) !== (x.lastShipmentAt?.getTime() ?? 0);
  }).slice(0, 1000);
  let changed = 0;
  for (let i = 0; i < stale.length; i += 200) {
    const rows = await db.select().from(L).where(inArray(L.id, stale.slice(i, i + 200).map((x) => x.id)));
    changed += await syncLeads(rows, now, s);
  }
  return { changed, reopened };
}

/** A lead closed by staff whose customer recharged afterwards: the payment wins. It opens again and Sales360 converts it. */
async function reopenPaid(now: Date) {
  const db = await getDb();
  const L = schema.crmLeads, R = schema.recharges;
  const rows = await db.select({ id: L.id, reason: L.lostReason }).from(L).where(and(eq(L.stage, "closed"), isNotNull(L.orgId), isNull(L.convertedAt),
    sql`exists (select 1 from ${R} where ${R.orgId} = ${L.orgId} and ${R.status} = 'credited' and ${R.method} <> 'demo' and ${R.amountPaise} > 0 and coalesce(${R.paidAt}, ${R.createdAt}) > ${L.stageChangedAt})`)).limit(100);
  const { addActivity } = await import("@/server/crm/leads");
  for (const r of rows) {
    const ok = await db.update(L).set({ stage: "interested", status: "interested", lostReason: null, stageChangedAt: now, updatedAt: now }).where(and(eq(L.id, r.id), eq(L.stage, "closed"))).returning({ id: L.id });
    if (ok.length) await addActivity(r.id, "status", `Opened again: the customer made a verified recharge after the lead was closed${r.reason ? ` (${r.reason.replace(/_/g, " ")})` : ""}`, null, { auto: true, reopened: true });
  }
  return rows.length;
}

// ---------------- health ----------------
const HEALTH_KEY = "sales360_flow_sync";
/** Job entry (every 5 min): runs the sweep and records the last good run, so Sales control can show a failure. */
export async function runSync(now = new Date()) {
  const db = await getDb();
  const save = (value: Record<string, unknown>) => db.insert(schema.pricingSettings).values({ key: HEALTH_KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  const before = await syncHealth();
  try {
    const r = await sweepLife(now, true);
    await save({ okAt: now.toISOString(), changed: r.changed });
    return r;
  } catch (e) {
    await save({ okAt: before.okAt, error: (e as Error).message.slice(0, 200), errorAt: now.toISOString() }).catch(() => null);
    throw e;
  }
}
export async function syncHealth(): Promise<{ okAt: string | null; error?: string; errorAt?: string }> {
  const { getSetting } = await import("@/server/quotes/service");
  const v = (await getSetting<{ okAt?: string | null; error?: string; errorAt?: string } | null>(HEALTH_KEY, null)).value;
  return { okAt: v?.okAt ?? null, error: v?.error, errorAt: v?.errorAt };
}
