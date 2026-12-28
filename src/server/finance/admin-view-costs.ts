import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { type BookedVia, bookedVia } from "@/server/carriers/booked-via";

/**
 * Admin view of a customer's portal (staff "Login as customer", owner 2026-12-12): every order shows what the courier
 * costs Vishwaship and the profit on it — the same figures as Admin → Profit & Loss (finance/pnl pnlShipments: courier
 * bill when billed, else the courier-confirmed or quoted cost; weight, RTO, messages; GST payable taken out).
 * Never computed for a customer's own session: callers check isAdminView first.
 */
export type OrderCost = { charged: number; cost: number; profit: number; gstNet: number; billed: boolean };

type ViewSession = { impersonatorId?: string | null; impersonatorKind?: string | null; customerPreview?: boolean } | null | undefined;
/** Staff opened this customer account from Admin (impersonation), in either view. Never the customer or a franchise. */
export const isStaffSession = (s: ViewSession) => !!s?.impersonatorId && s.impersonatorKind === "staff";
/** Staff session with "Admin view" on: cost, profit and courier partner may be sent. False in "Customer view" (owner 2026-12-29). */
export const isAdminView = (s: ViewSession) => isStaffSession(s) && !s?.customerPreview;

/** Courier partner each shipment was booked through, by shipment id. Admin view only: callers check isAdminView first. */
export async function partnersForShipments(orgId: string, shipmentIds: Array<string | null | undefined>): Promise<Record<string, BookedVia>> {
  const ids = [...new Set(shipmentIds.filter((x): x is string => !!x))];
  if (!ids.length) return {};
  const db = await getDb(), S = schema.shipments, A = schema.providerAccounts;
  const rows = await db.select({ id: S.id, provider: S.provider, mode: schema.orders.mode, adapter: A.adapter, cfg: A.configPublic }).from(S)
    .innerJoin(schema.orders, eq(schema.orders.id, S.orderId)).leftJoin(A, eq(A.id, S.providerAccountId))
    .where(and(eq(S.orgId, orgId), inArray(S.id, ids)));
  return Object.fromEntries(rows.map((r) => [r.id, bookedVia(r.provider, r.adapter ? { adapter: r.adapter, cfg: r.cfg } : null, r.mode)]));
}

/** Cost and profit per shipment id (incl. GST, paise). Shipments not booked / cancelled are left out.
 * orgId null = any customer (Admin → All Orders). */
export async function costsForShipments(orgId: string | null, shipmentIds: Array<string | null | undefined>): Promise<Record<string, OrderCost>> {
  const ids = [...new Set(shipmentIds.filter((x): x is string => !!x))];
  if (!ids.length) return {};
  const { pnlShipments } = await import("@/server/finance/pnl");
  const { rows } = await pnlShipments(null, orgId ?? undefined, undefined, undefined, ids);
  return Object.fromEntries(rows.map((r) => [r.id, { charged: r.charged, cost: r.cost, profit: r.profit, gstNet: r.gstNet, billed: r.billed }]));
}
