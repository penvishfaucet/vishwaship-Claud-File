import "server-only";

/**
 * Admin view of a customer's portal (staff "Login as customer", owner 2026-12-12): every order shows what the courier
 * costs Vishwaship and the profit on it — the same figures as Admin → Profit & Loss (finance/pnl pnlShipments: courier
 * bill when billed, else the courier-confirmed or quoted cost; weight, RTO, messages; GST payable taken out).
 * Never computed for a customer's own session: callers check isAdminView first.
 */
export type OrderCost = { charged: number; cost: number; profit: number; gstNet: number; billed: boolean };

/** True only when staff opened this customer account from Admin (impersonation), never for the customer or a franchise. */
export const isAdminView = (s: { impersonatorId?: string | null; impersonatorKind?: string | null } | null | undefined) =>
  !!s?.impersonatorId && s.impersonatorKind === "staff";

/** Cost and profit per shipment id (incl. GST, paise). Shipments not booked / cancelled are left out.
 * orgId null = any customer (Admin → All Orders). */
export async function costsForShipments(orgId: string | null, shipmentIds: Array<string | null | undefined>): Promise<Record<string, OrderCost>> {
  const ids = [...new Set(shipmentIds.filter((x): x is string => !!x))];
  if (!ids.length) return {};
  const { pnlShipments } = await import("@/server/finance/pnl");
  const { rows } = await pnlShipments(null, orgId ?? undefined, undefined, undefined, ids);
  return Object.fromEntries(rows.map((r) => [r.id, { charged: r.charged, cost: r.cost, profit: r.profit, gstNet: r.gstNet, billed: r.billed }]));
}
