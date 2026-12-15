import "server-only";
import { and, count, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { orgSetting } from "@/server/couriers";
import { onboardingState } from "@/server/onboarding";
import { bucketCounts } from "./buckets";
import { CHECKLIST_STEPS, DAILY_WORK_DEFAULTS, DAILY_WORK_SCHEMA, type ChecklistKey, type DailyWorkSettings, type DeliveryRate } from "@/lib/client-daily";

/**
 * Phase 3: the client's "today" numbers, first-run checklist, courier delivery rates and reminders.
 * Everything here is read-only for money: nothing is charged, booked or sent to a buyer from this file.
 */
const DAY = 86_400_000;
const istDay = (at = new Date()) => new Date(at.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const istMidnight = (at = new Date()) => new Date(Date.parse(`${istDay(at)}T00:00:00+05:30`));

/** The switch for the client-facing Phase 3 additions. Off in production until the owner turns it on. */
export async function clientDailyWorkOn(): Promise<boolean> {
  if (process.env.NODE_ENV !== "production") return true;
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "client_daily_work"));
  return (row?.value as { on?: boolean } | undefined)?.on === true;
}

export async function dailyWorkSettings(orgId: string): Promise<DailyWorkSettings> {
  const raw = await orgSetting<unknown>(orgId, "daily_work");
  const p = DAILY_WORK_SCHEMA.safeParse(raw ?? {});
  return p.success ? p.data : DAILY_WORK_DEFAULTS;
}

export interface ClientToday {
  toShip: number; inTransit: number; deliveredToday: number;
  ndr: { open: number; nextDeadline: Date | null; overdue: number };
  cod: { duePaise: number; nextPayOn: string | null };
  wallet: { availablePaise: number; thresholdPaise: number; low: boolean };
}

/** Today's numbers for the client home. Open work looks back 90 days so that nothing old is hidden. */
export async function clientToday(orgId: string, now = new Date()): Promise<ClientToday> {
  const db = await getDb();
  const range = { from: new Date(now.getTime() - 90 * DAY), to: now };
  const c = await bucketCounts(orgId, range, ["new", "assigned", "scheduled", "in_transit", "ofd"]);
  const [del] = await db.select({ n: count() }).from(schema.shipments).where(and(eq(schema.shipments.orgId, orgId), eq(schema.shipments.status, "delivered"), gte(schema.shipments.deliveredAt, istMidnight(now))));
  const cases = await db.select({ deadlineAt: schema.ndrCases.deadlineAt }).from(schema.ndrCases)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.ndrCases.shipmentId))
    .where(and(eq(schema.ndrCases.orgId, orgId), eq(schema.ndrCases.kind, "ndr"), eq(schema.ndrCases.status, "open"), eq(schema.shipments.status, "ndr")));
  const deadlines = cases.map((x) => x.deadlineAt).filter((d): d is Date => !!d).sort((a, b) => +a - +b);
  const upcoming = deadlines.filter((d) => d > now);
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const availablePaise = w ? w.postedPaise - w.reservedPaise : 0;
  const s = await dailyWorkSettings(orgId);
  return {
    toShip: c.new + c.assigned + c.scheduled, inTransit: c.in_transit + c.ofd, deliveredToday: del?.n ?? 0,
    ndr: { open: cases.length, nextDeadline: upcoming[0] ?? null, overdue: deadlines.length - upcoming.length },
    cod: await codDue(orgId, now),
    wallet: { availablePaise, thresholdPaise: s.lowWalletPaise, low: s.lowWalletPaise > 0 && availablePaise < s.lowWalletPaise },
  };
}

/** COD that Vishwaship still has to pay this client, from the existing payout schedule (nothing is calculated anew). */
export async function codDue(orgId: string, now = new Date()): Promise<{ duePaise: number; nextPayOn: string | null }> {
  try {
    const { payoutSchedule } = await import("@/server/cod/payouts");
    const rows = await payoutSchedule(now, [orgId]);
    const mine = rows.filter((r) => r.orgId === orgId);
    return { duePaise: mine.reduce((t, r) => t + Math.max(0, r.netPaise), 0), nextPayOn: mine.map((r) => r.payOn).sort()[0] ?? null };
  } catch (e) {
    console.error("[client today] cod", (e as Error).message);
    return { duePaise: 0, nextPayOn: null };
  }
}

/** Share of this client's own finished parcels that each courier delivered, last 90 days (delivered vs returned). */
export async function carrierDeliveryRates(orgId: string, now = new Date()): Promise<DeliveryRate[]> {
  const db = await getDb();
  const rows = await db.select({ carrierCode: schema.shipments.carrierCode, status: schema.shipments.status, n: count() }).from(schema.shipments)
    .where(and(eq(schema.shipments.orgId, orgId), inArray(schema.shipments.status, ["delivered", "rto_delivered"]), gte(schema.shipments.createdAt, new Date(now.getTime() - 90 * DAY))))
    .groupBy(schema.shipments.carrierCode, schema.shipments.status);
  const m = new Map<string, DeliveryRate>();
  for (const r of rows) {
    const x = m.get(r.carrierCode) ?? { carrierCode: r.carrierCode, delivered: 0, total: 0 };
    x.total += r.n; if (r.status === "delivered") x.delivered += r.n;
    m.set(r.carrierCode, x);
  }
  return [...m.values()];
}

// ---------- first-run checklist ----------
export interface ClientChecklist {
  steps: Array<{ key: ChecklistKey; label: string; help: string; href: string; action: string; done: boolean; note?: string }>;
  doneCount: number; complete: boolean; dismissed: boolean;
  handoff: { salesName: string | null; note: string | null; at: Date | null } | null;
}

export async function clientChecklist(orgId: string): Promise<ClientChecklist> {
  const db = await getDb();
  const ob = await onboardingState(orgId);
  const [wh] = await db.select({ n: count() }).from(schema.warehouses).where(eq(schema.warehouses.orgId, orgId));
  const [sh] = await db.select({ n: count() }).from(schema.shipments).where(eq(schema.shipments.orgId, orgId));
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const [rc] = await db.select({ n: count() }).from(schema.recharges).where(and(eq(schema.recharges.orgId, orgId), inArray(schema.recharges.status, ["credited", "captured"])));
  const done: Record<ChecklistKey, boolean> = {
    kyc: ob.step === "active", pickup: (wh?.n ?? 0) > 0,
    wallet: (rc?.n ?? 0) > 0 || (w ? w.postedPaise > 0 : false), first_shipment: (sh?.n ?? 0) > 0,
  };
  const kycNote = ob.step === "review" ? "Under review by Vishwaship" : ob.step === "resubmit" ? "Changes were asked for" : undefined;
  const steps = CHECKLIST_STEPS.map((s) => ({ ...s, done: done[s.key], ...(s.key === "kyc" && kycNote ? { note: kycNote } : {}) }));
  const [row] = await db.select().from(schema.clientChecklists).where(eq(schema.clientChecklists.orgId, orgId));
  const [org] = await db.select({ salesUserId: schema.orgs.salesUserId, salesFrom: schema.orgs.salesFrom }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const salesId = row?.salesUserId ?? org?.salesUserId ?? null;
  const [sales] = salesId ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, salesId)) : [];
  const complete = steps.every((s) => s.done);
  if (complete && !row?.completedAt) {
    await db.insert(schema.clientChecklists).values({ orgId, salesUserId: salesId, completedAt: new Date() })
      .onConflictDoUpdate({ target: schema.clientChecklists.orgId, set: { completedAt: new Date() } });
  }
  return {
    steps, doneCount: steps.filter((s) => s.done).length, complete, dismissed: !!row?.dismissedAt,
    handoff: salesId || row?.handoffNote ? { salesName: sales?.name ?? null, note: row?.handoffNote ?? null, at: row?.handedOffAt ?? org?.salesFrom ?? null } : null,
  };
}

export async function dismissChecklist(orgId: string) {
  const db = await getDb();
  await db.insert(schema.clientChecklists).values({ orgId, dismissedAt: new Date() }).onConflictDoUpdate({ target: schema.clientChecklists.orgId, set: { dismissedAt: new Date() } });
}

/** Sales handoff: who brought the client in and what the client was promised or needs. Written by staff, read by the client's checklist and by support. */
export async function recordHandoff(a: { orgId: string; staffUserId: string; salesUserId?: string | null; note: string }) {
  const db = await getDb();
  const note = a.note.trim().slice(0, 1000);
  if (!note) throw new Error("Write a short handoff note.");
  const [org] = await db.select({ id: schema.orgs.id, salesUserId: schema.orgs.salesUserId }).from(schema.orgs).where(eq(schema.orgs.id, a.orgId));
  if (!org) throw new Error("Client not found.");
  const salesUserId = a.salesUserId ?? org.salesUserId ?? a.staffUserId;
  const set = { salesUserId, handoffNote: note, handedOffAt: new Date(), handedOffBy: a.staffUserId };
  await db.insert(schema.clientChecklists).values({ orgId: a.orgId, ...set }).onConflictDoUpdate({ target: schema.clientChecklists.orgId, set });
  const { audit } = await import("@/server/audit");
  await audit({ actorUserId: a.staffUserId, actorKind: "staff", orgId: a.orgId, action: "client.handoff", targetType: "org", targetId: a.orgId, details: { salesUserId } });
}

// ---------- reminders (in-portal alerts only; never a charge, never a message to a buyer) ----------
async function once(orgId: string, kind: string, ref: string, day: string): Promise<boolean> {
  const db = await getDb();
  const r = await db.insert(schema.clientReminders).values({ id: newId("crm"), orgId, kind, ref, day }).onConflictDoNothing().returning({ id: schema.clientReminders.id });
  return r.length > 0;
}

/**
 * One round of client reminders. Low wallet: at most one alert a day per client, only if they set a threshold.
 * NDR: one alert per case when its deadline is within 24 hours and the client has not chosen an action yet.
 */
export async function runClientReminders(now = new Date()): Promise<{ lowWallet: number; ndr: number }> {
  const out = { lowWallet: 0, ndr: 0 };
  if (!(await clientDailyWorkOn())) return out;
  const db = await getDb();
  const day = istDay(now);
  const settings = await db.select().from(schema.orgSettings).where(eq(schema.orgSettings.key, "daily_work"));
  const off = new Set<string>();
  for (const row of settings) {
    const p = DAILY_WORK_SCHEMA.safeParse(row.value);
    if (!p.success) continue;
    if (!p.data.reminders) { off.add(row.orgId); continue; }
    if (p.data.lowWalletPaise <= 0) continue;
    const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, row.orgId));
    const available = w ? w.postedPaise - w.reservedPaise : 0;
    if (available >= p.data.lowWalletPaise) continue;
    if (!(await once(row.orgId, "low_wallet", "", day))) continue;
    await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: row.orgId, kind: "billing", title: `Wallet balance is ₹${(available / 100).toFixed(2)}, below your alert level of ₹${(p.data.lowWalletPaise / 100).toFixed(0)}. Recharge to keep booking.`, href: "/portal/recharge/" });
    out.lowWallet++;
  }
  const due = await db.select({ id: schema.ndrCases.id, orgId: schema.ndrCases.orgId, deadlineAt: schema.ndrCases.deadlineAt, awb: schema.shipments.awb }).from(schema.ndrCases)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.ndrCases.shipmentId))
    .where(and(eq(schema.ndrCases.kind, "ndr"), eq(schema.ndrCases.status, "open"), eq(schema.shipments.status, "ndr"), isNotNull(schema.ndrCases.deadlineAt), gte(schema.ndrCases.deadlineAt, now), lte(schema.ndrCases.deadlineAt, new Date(now.getTime() + DAY))));
  for (const c of due) {
    if (off.has(c.orgId)) continue;
    if (!(await once(c.orgId, "ndr_deadline", c.id, "once"))) continue;
    const by = c.deadlineAt!.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: c.orgId, kind: "ndr", title: `Failed delivery${c.awb ? ` ${c.awb}` : ""}: choose reattempt, new address or return by ${by}.`, href: "/portal/ndr/" });
    out.ndr++;
  }
  return out;
}

