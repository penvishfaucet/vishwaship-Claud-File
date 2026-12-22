import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { pnlShipments } from "@/server/finance/pnl";
import { rtoReport } from "./charges";

/**
 * Admin → Finance → RTO Charges: per return, what the courier took and when, what left the customer's wallet and when
 * (read from the wallet ledger itself, not from a summary), and what the order earned or lost.
 */
export type RtoView = "all" | "charged" | "waiting" | "check" | "included";
export const RTO_VIEWS: Record<RtoView, string> = { all: "All", charged: "Charged to customer", waiting: "Courier has not charged yet", check: "Needs your check", included: "RTO included in plan" };

export async function rtoLedger(f: { q?: string; from?: string; to?: string; view?: RtoView }) {
  const db = await getDb();
  const q = f.q?.trim().toLowerCase();
  const all = (await rtoReport(null, { from: f.from, to: f.to }, { internal: true }))
    .filter((r) => !q || [r.awb, r.orderNumber, r.customer].some((x) => String(x ?? "").toLowerCase().includes(q)));
  const ids = all.map((r) => r.shipmentId);
  const L = schema.ledgerEntries;
  const moves = ids.length ? await db.select({ ship: L.refId, id: L.id, at: L.createdAt, amount: L.amountPaise, balance: L.balanceAfterPaise }).from(L)
    .where(and(eq(L.refType, "shipment"), inArray(L.refId, ids), inArray(L.kind, ["rto_charge", "rto_credit"]))).orderBy(desc(L.createdAt)) : [];
  const pnl = ids.length ? new Map((await pnlShipments(null, undefined, undefined, undefined, ids)).rows.map((p) => [p.id, p])) : new Map();
  const rows = all.map((r) => {
    const mine = moves.filter((m) => m.ship === r.shipmentId);
    const taken = -mine.reduce((t, m) => t + m.amount, 0);
    const p = pnl.get(r.shipmentId) as { profit: number; cost: number; charged: number } | undefined;
    const view: Exclude<RtoView, "all"> = r.holdReason ? "check" : r.covered ? "included" : r.estimated ? "waiting" : "charged";
    return { ...r, moves: mine, takenPaise: taken, profitPaise: p?.profit ?? null, totalCostPaise: p?.cost ?? null, totalChargedPaise: p?.charged ?? null, view,
      /** the record and the wallet ledger must always agree */
      mismatch: taken !== r.chargedPaise };
  });
  const count = (v: RtoView) => (v === "all" ? rows.length : rows.filter((r) => r.view === v).length);
  const totals = { courier: rows.reduce((t, r) => t + (r.courierRtoPaise ?? 0), 0), customer: rows.reduce((t, r) => t + r.takenPaise, 0), profit: rows.reduce((t, r) => t + (r.profitPaise ?? 0), 0) };
  return { rows: f.view && f.view !== "all" ? rows.filter((r) => r.view === f.view) : rows, totals, counts: Object.fromEntries((Object.keys(RTO_VIEWS) as RtoView[]).map((v) => [v, count(v)])) as Record<RtoView, number> };
}
