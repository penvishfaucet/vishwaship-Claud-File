import "server-only";
import { and, eq, inArray, or } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { quickpostDiscrepancies, type QuickpostDiscrepancy } from "@/server/providers/quickpost";
import { providerContext } from "@/server/providers/registry";
import { courierGaveBack, disputeWon, dueText, raiseWeightDiscrepancy } from "./service";

/**
 * QuickPost weight discrepancies, read by the server (owner 2026-12-23: AWB 52710410705445 was re-weighed 1 → 2 kg and
 * showed only in QuickPost's panel, so the customer could neither accept nor dispute it and was never charged).
 *
 * Every 30 minutes the B2C and the Cargo list are read with the login saved on the QuickPost B2C account, and each new row
 * goes through raiseWeightDiscrepancy: the same path, margin and GST as every other courier partner.
 * The customer is debited at once (owner 2026-12-24). QuickPost closes a dispute after 24 hours, so the customer's time ends CLIENT_BUFFER_HOURS before that:
 * staff can still raise the dispute in QuickPost's panel.
 */
const KEY = "quickpost_weight_sync";
const HOUR = 3600_000;
export const CLIENT_BUFFER_HOURS = 3;
/** The customer always gets some time: with less than this left at QuickPost, 24 hours from now. */
const MIN_CLIENT_HOURS = 6;
export type QuickpostSyncResult = { at: string; ok: boolean; message: string; /** login refused: the schedule stops until staff presses "Sync now" (a repeated login could send OTPs or lock the account). */ loginRefused?: boolean };

export function quickpostClientDeadline(partner: Date | null, now = new Date()): Date | undefined {
  if (!partner) return undefined;
  const t = partner.getTime() - CLIENT_BUFFER_HOURS * HOUR;
  return new Date(t - now.getTime() >= MIN_CLIENT_HOURS * HOUR ? t : now.getTime() + 24 * HOUR);
}

export async function quickpostSyncStatus(): Promise<QuickpostSyncResult | null> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  return ((r?.value ?? {}) as { last?: QuickpostSyncResult }).last ?? null;
}

/** Statuses at QuickPost that mean "this charge stands or is being decided"; any other word is not raised, only counted. */
const LIVE = /^(new|pending|accepted|discrepancy raised|discrepancy declined|escalated)$/;

export async function syncQuickpostWeights(opts: { scheduled?: boolean; now?: Date } = {}): Promise<QuickpostSyncResult> {
  const db = await getDb();
  const now = opts.now ?? new Date();
  const before = await quickpostSyncStatus();
  if (opts.scheduled && before?.loginRefused) return before;
  const accts = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "quickpost"), inArray(schema.providerAccounts.status, ["enabled", "paused", "disabled"])));
  const n = { rows: 0, raised: 0, revised: 0, known: 0, foreign: 0, odd: 0 };
  const errors: string[] = [];
  let loginRefused = false, read = false;
  for (const acct of accts) {
    if (!acct.secretsEnc) continue;
    const ctx = await providerContext(acct);
    for (const mode of ["b2c", "cargo"] as const) {
      const r = await quickpostDiscrepancies(ctx, mode);
      if (!r.ok) { errors.push(`${mode === "b2c" ? "B2C" : "Cargo"}: ${r.error.message}`); if (r.error.category === "auth") { loginRefused = true; break; } continue; }
      read = true;
      n.rows += r.value.length;
      for (const x of r.value) {
        try { await one(x); } catch (e) { errors.push(`${x.awb}: ${(e as Error).message}`); }
      }
    }
  }
  async function one(x: QuickpostDiscrepancy) {
    const S = schema.shipments;
    const [sh] = await db.select({ id: S.id }).from(S).where(and(inArray(S.provider, ["quickpost", "quickpost_b2b"]), or(eq(S.awb, x.awb), eq(S.lrNumber, x.awb)))).limit(1);
    if (!sh) { n.foreign++; return; }
    if (!LIVE.test(x.status)) { n.odd++; await noteAnswer(sh.id, x); return; }
    const deadlineAt = quickpostClientDeadline(x.deadline, now);
    const res = await raiseWeightDiscrepancy({ shipmentId: sh.id, carrierGrams: x.chargedGrams, courierExtraPaise: x.extraPreTaxPaise, source: "api", partnerDeadline: x.deadline, ...(deadlineAt ? { deadlineAt } : {}),
      evidence: [{ kind: "courier", label: `Courier re-weigh: charged ${(x.chargedGrams / 1000).toFixed(2)} kg${x.deadGrams ? ` (scale ${(x.deadGrams / 1000).toFixed(2)} kg)` : ""}` }] });
    if (res.status === "created") n.raised++;
    else if (res.status === "revised" || res.status === "revision_pending") n.revised++;
    else n.known++;
    await noteAnswer(sh.id, x);
  }
  // no account set up = nothing to report
  if (!accts.some((a) => a.secretsEnc)) return { at: now.toISOString(), ok: false, message: "QuickPost login is not saved (Courier Integrations → QuickPost)" };
  const message = [read ? `${n.rows} on QuickPost · ${n.raised} new raised · ${n.known} already here${n.revised ? ` · ${n.revised} revised` : ""}${n.foreign ? ` · ${n.foreign} not Vishwaship shipments` : ""}${n.odd ? ` · ${n.odd} closed at QuickPost` : ""}` : "", ...errors.slice(0, 3)].filter(Boolean).join(" · ");
  const last: QuickpostSyncResult = { at: now.toISOString(), ok: !errors.length, message: message.slice(0, 500), ...(loginRefused ? { loginRefused } : {}) };
  await db.insert(schema.pricingSettings).values({ key: KEY, value: { last } }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: { last }, updatedAt: new Date() } });
  if (loginRefused && !before?.loginRefused) await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "weight_discrepancy", href: "/admin/disputes/", perm: "shipments.read", title: `QuickPost weight discrepancies are not being read: ${errors[0] ?? "login refused"}`.slice(0, 200) });
  return last;
}

/** QuickPost's answer to a dispute the customer raised: staff is told once per change; a clear answer settles the money by itself, an unclear one is decided by staff. */
async function noteAnswer(shipmentId: string, x: QuickpostDiscrepancy) {
  const db = await getDb(), W = schema.weightDisputes;
  const [d] = await db.select().from(W).where(eq(W.shipmentId, shipmentId)).limit(1);
  const c = (d?.calc ?? {}) as { partnerStatus?: string };
  if (!d || c.partnerStatus === x.status) return;
  await db.update(W).set({ calc: { ...c, partnerStatus: x.status } }).where(eq(W.id, d.id));
  if (d.status !== "disputed" || /^(new|pending|discrepancy raised|escalated)$/.test(x.status)) return;
  // dispute won → refund; refused → stays debited, both by themselves (owner 2026-12-24)
  if (disputeWon(x.status) && (await courierGaveBack(shipmentId, 0, "quickpost_status")) === "refunded") return;
  if (x.status === "discrepancy declined" && d.chargedAt) { await (await import("@/server/admin/disputes")).resolveWeightDispute(d.id, "charge", null); return; }
  await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "weight_dispute", href: `/admin/disputes/?id=${d.id}`, perm: "shipments.read",
    title: `QuickPost ${x.status === "accepted" ? "closed the weight charge as accepted" : x.status === "discrepancy declined" ? "declined the weight dispute" : `answered "${x.status}" to the weight dispute`} on AWB ${x.awb}: press Charge (stays debited) or Waive (refund)${x.deadline ? ` (its deadline was ${dueText(x.deadline)})` : ""}`.slice(0, 200) });
  await audit({ actorKind: "system", orgId: d.orgId, action: "weight_dispute.partner_answer", targetType: "weight_dispute", targetId: d.id, details: { status: x.status } });
}
