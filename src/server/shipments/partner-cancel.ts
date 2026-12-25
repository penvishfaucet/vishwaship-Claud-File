import { SHIPMOZO_NAME, type ShipmozoAccount } from "@/lib/shipmozo-accounts";
import "server-only";
import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { PANEL_BASE, panelSession, rowsOf } from "@/server/weight/shipmozo-panel";
import { closeCancelledShipment } from "./cancel";

/**
 * Shipmozo cancels some orders itself (e.g. a failed pickup) — owner 2026-12-18, VSMXN41OVT / AWB 153291464409147:
 * Shipmozo cancelled it and refunded us, but the courier's tracking kept saying "Pickup pending", so our portal showed
 * it active and the customer's charge was never returned.
 *
 * Proof used: the Shipmozo panel passbook line "Order Cancel amount Received" (ref …/ORCL/…) naming the AWB — money
 * actually returned to us. Only shipments not picked up yet, or already shown as cancelled, are matched. Such a shipment is closed on our side without
 * asking the courier again, and the customer's charge is refunded with the same ledger key as any cancel (never twice).
 */
const PRE_PICKUP = ["booked", "pickup_pending"];
export type PartnerCancelResult = { at: string; ok: boolean; message: string; checked: number; lines: number; cancelled: string[]; /** cancelled here, charged by the partner, no refund line in their passbook after a day */ refundMissing?: string[] };

/** A passbook row that says the partner returned an order's charge because the order was cancelled. */
export function isCancelRefundRow(row: Record<string, unknown>): boolean {
  const t = JSON.stringify(row);
  return /order\s*cancel(l?ed)?\s*amount\s*received|\/ORCL\//i.test(t) && !/debit|reversal\s*of\s*refund/i.test(t);
}

/** AWBs (from `awbs`) that a cancel-refund passbook row names. */
export function cancelledAwbsIn(rows: Array<Record<string, unknown>>, awbs: string[]): Set<string> {
  const out = new Set<string>();
  const list = awbs.filter((a) => a && a.length >= 8);
  for (const r of rows) {
    if (!isCancelRefundRow(r)) continue;
    // field names of the panel API are not documented: look for the whole AWB anywhere in the line (nested too)
    const text = JSON.stringify(r);
    for (const a of list) {
      const esc = a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(^|[^0-9A-Za-z])${esc}([^0-9A-Za-z]|$)`).test(text)) out.add(a);
    }
  }
  return out;
}

/** Shipments cancelled on our side that the partner charged and has not refunded (owner 2026-12-24: check that our money came back). */
export function missingRefunds(rows: Array<Record<string, unknown>>, ships: Array<{ awb: string | null; ref: string | null; no: string }>): string[] {
  const ids = (s: (typeof ships)[number]) => [s.awb, s.ref].filter((x): x is string => !!x);
  const all = ships.flatMap(ids), back = cancelledAwbsIn(rows, all), text = rows.filter((r) => !isCancelRefundRow(r)).map((r) => JSON.stringify(r)).join("\n");
  return ships.filter((s) => ids(s).some((i) => i.length >= 8 && text.includes(i)) && !ids(s).some((i) => back.has(i))).map((s) => `${s.no} (${s.awb})`);
}
/** Our money did not come back: the partner is asked by mail, once per shipment and at most 5 in one round. Returns what could not be mailed. */
async function askRefund(ships: Array<{ id: string; orderId: string; orgId: string; awb: string | null; no: string }>): Promise<string[]> {
  const db = await getDb(), A = schema.auditLog, left: string[] = [];
  let sent = 0;
  for (const s of ships) {
    const [asked] = await db.select({ id: A.id }).from(A).where(and(eq(A.targetId, s.orderId), eq(A.action, "shipment.partner_refund_asked"))).limit(1);
    if (asked || sent >= 5) continue;
    const mailed = await (await import("@/server/support-agent/cancel-mail")).mailRefundMissing(s.id).catch((e) => { console.error("[refund mail]", (e as Error).message); return false; });
    if (!mailed) { left.push(`${s.no} (${s.awb})`); continue; }
    sent++;
    await audit({ actorKind: "system", orgId: s.orgId, action: "shipment.partner_refund_asked", targetType: "order", targetId: s.orderId, details: { awb: s.awb } });
  }
  return left;
}
/** One alert for each new list, not one every 3 hours. */
async function alertMissing(name: string, list: string[]) {
  const db = await getDb(), A = schema.staffAlerts;
  const title = `${name} has not refunded ${list.length} cancelled shipment(s): ${list.join(", ")}`.slice(0, 200);
  const [told] = await db.select({ id: A.id }).from(A).where(eq(A.title, title)).limit(1);
  if (!told) await db.insert(A).values({ id: newId("sal"), kind: "partner_wallet_problem", title, href: "/admin/partner-wallets/", perm: "staff.manage" });
}

/** Every passbook line of the last `days` days (also read by rto/auto.ts). */
export async function passbookRows(token: string, days: number, f: typeof fetch) {
  const day = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const now = Date.now();
  const q = (page: number) => new URLSearchParams({ page: String(page), date: `${day(new Date(now - days * 86400_000))} to ${day(new Date(now + 86400_000))}`, from: "WEB", auth_key: token });
  const rows: Array<Record<string, unknown>> = [];
  let first = "";
  for (let page = 1; page <= 60; page++) {
    const r = await f(`${PANEL_BASE}/passbook?${q(page)}`, { headers: { accept: "application/json", authorization: `Bearer ${token}`, auth_key: token } });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const got = rowsOf(j.data ?? j);
    if (!got.length) break;
    const key = JSON.stringify(got[0]);
    if (page === 1) first = key; else if (key === first) break; // a server that ignores "page" repeats page 1
    rows.push(...got);
  }
  return rows;
}

/** Find Shipmozo-cancelled shipments still open on our side and close + refund them. `commit: false` only reports. */
export async function sweepShipmozoCancels(opts: { commit?: boolean; account?: ShipmozoAccount; days?: number; fetchImpl?: typeof fetch } = {}): Promise<PartnerCancelResult> {
  const at = new Date().toISOString();
  const commit = opts.commit ?? true, acct = opts.account ?? "shipmozo", name = SHIPMOZO_NAME[acct];
  const db = await getDb();
  const open = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(and(eq(schema.shipments.provider, acct), eq(schema.shipments.bookingStatus, "confirmed"), inArray(schema.shipments.status, [...PRE_PICKUP, "cancelled"]), isNotNull(schema.shipments.awb)));
  const cancelledHere = await db.select({ id: schema.shipments.id, orderId: schema.shipments.orderId, orgId: schema.shipments.orgId, awb: schema.shipments.awb, ref: schema.shipments.providerOrderRef, no: schema.orders.orderNumber }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(and(eq(schema.shipments.provider, acct), eq(schema.shipments.bookingStatus, "cancelled"), isNotNull(schema.shipments.awb), gte(schema.shipments.createdAt, new Date(Date.now() - 30 * 86400_000)),
      sql`not exists (select 1 from audit_log l where l.target_id = ${schema.orders.id} and l.action in ('shipment.cancel', 'shipment.partner_cancelled') and l.created_at > now() - interval '1 day')`));
  if (!open.length && !cancelledHere.length) return { at, ok: true, message: `No ${name} shipment waiting for pickup`, checked: 0, lines: 0, cancelled: [] };
  const sess = await panelSession(opts.fetchImpl ?? fetch, acct);
  if ("error" in sess) return { at, ok: false, message: sess.error, checked: open.length, lines: 0, cancelled: [] };
  const rows = await passbookRows(sess.token, opts.days ?? 45, opts.fetchImpl ?? fetch);
  // a cancel line may name the AWB or Shipmozo's own order id (61041AP…): either is enough
  const hit = cancelledAwbsIn(rows, open.flatMap((x) => [String(x.s.awb), String(x.s.providerOrderRef ?? "")]));
  const refundMissing = missingRefunds(rows, cancelledHere);
  if (commit && refundMissing.length) {
    const unsent = await askRefund(cancelledHere.filter((s) => refundMissing.includes(`${s.no} (${s.awb})`)));
    if (unsent.length) await alertMissing(name, unsent);
  }
  const done: string[] = [];
  for (const { s, o } of open) {
    if (!hit.has(String(s.awb)) && !(s.providerOrderRef && hit.has(s.providerOrderRef))) continue;
    done.push(`${o.orderNumber} (${s.awb})`);
    if (!commit) continue;
    const { refundedPaise } = await closeCancelledShipment(o, s, { orgId: o.orgId, actorUserId: null, notifyBuyer: false });
    await audit({ actorKind: "system", orgId: o.orgId, action: "shipment.partner_cancelled", targetType: "order", targetId: o.id, details: { awb: s.awb, provider: acct, refundedPaise, proof: "Shipmozo passbook: Order Cancel amount Received" } });
    if (refundedPaise > 0) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: o.orgId, kind: "tracking", title: `${o.orderNumber}: cancelled by the courier before pickup (AWB ${s.awb}) — shipping charge refunded to your wallet. Book it again to send it.`, href: `/portal/orders/${o.id}/` }).catch(() => null);
  }
  const message = `${open.length} ${name} shipment(s) waiting for pickup checked against ${rows.length} passbook line(s)` + (done.length ? ` · ${commit ? "cancelled + refunded" : "would cancel + refund"}: ${done.join(", ")}` : " · none cancelled by Shipmozo");
  if (done.length || !rows.length) console.log("[shipmozo partner cancel]", message);
  return { at, ok: rows.length > 0, message, checked: open.length, lines: rows.length, cancelled: done, refundMissing };
}
