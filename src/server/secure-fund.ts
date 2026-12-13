import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";

/**
 * Vishwaship Secure Fund (owner 2026-12-14): every Secure fee collected (pre-tax; the GST on it is paid to the government)
 * goes into this fund, and every Secure claim paid to a customer's wallet comes out of it. It is kept apart from shipment
 * profit (src/server/finance/pnl.ts leaves the fee out). A cancelled shipment refunds its fee, so it is not counted.
 */
export type SecureFundRow = { shipmentId: string; orgName: string; orderNumber: string; awb: string | null; carrier: string; at: Date; invoicePaise: number; feePaise: number; gstPaise: number; claimPaidPaise: number; openClaim: string | null };
export type SecureClaimRow = { ticketNumber: string; orgName: string; orderNumber: string | null; at: Date; paidPaise: number | null; status: string };
export type SecureFund = {
  collectedPaise: number; gstPaise: number; claimsPaidPaise: number; balancePaise: number;
  shipments: number; invoiceCoveredPaise: number; claimsPaid: number; claimsOpen: number;
  rows: SecureFundRow[]; claims: SecureClaimRow[]; months: Array<{ month: string; collectedPaise: number; claimsPaidPaise: number }>;
};

const rowsOf = (r: unknown) => ((r as { rows?: Record<string, unknown>[] }).rows ?? (r as Record<string, unknown>[]));
const n = (v: unknown) => Number(v ?? 0) || 0;

export async function secureFund(): Promise<SecureFund> {
  const db = await getDb();
  const [sh, cl] = await Promise.all([
    db.execute(sql`
      select s.id, s.awb, s.carrier_name, s.created_at, o.order_number, g.name as org_name,
        (q.priced->'secure'->>'feePrePaise')::numeric as fee, (q.priced->'secure'->>'invoicePaise')::numeric as invoice, coalesce((q.priced->>'gstBps')::numeric, 1800) as gst_bps,
        (select coalesce(sum(le.amount_paise), 0) from tickets t join ledger_entries le on le.idempotency_key = 'secure_claim:' || t.id where t.shipment_id = s.id) as paid,
        (select t.number from tickets t where t.shipment_id = s.id and t.category = 'secure_claim' and t.status not in ('resolved', 'closed') limit 1) as open_claim
      from shipments s join quotes q on q.id = s.quote_id join orders o on o.id = s.order_id join orgs g on g.id = s.org_id
      where q.priced->'secure' is not null and s.booking_status = 'confirmed' and s.status <> 'cancelled'
      order by s.created_at desc`),
    db.execute(sql`
      select t.number, t.order_number, t.status, t.created_at, g.name as org_name, le.amount_paise as paid, le.created_at as paid_at
      from tickets t join orgs g on g.id = t.org_id left join ledger_entries le on le.idempotency_key = 'secure_claim:' || t.id
      where t.category = 'secure_claim' order by t.created_at desc`),
  ]);
  const rows: SecureFundRow[] = rowsOf(sh).map((x) => {
    const fee = n(x.fee);
    return { shipmentId: String(x.id), orgName: String(x.org_name), orderNumber: String(x.order_number), awb: (x.awb as string | null) ?? null, carrier: String(x.carrier_name), at: new Date(x.created_at as string),
      invoicePaise: n(x.invoice), feePaise: fee, gstPaise: Math.round((fee * n(x.gst_bps)) / 10_000), claimPaidPaise: n(x.paid), openClaim: (x.open_claim as string | null) ?? null };
  });
  const claims: SecureClaimRow[] = rowsOf(cl).map((x) => ({ ticketNumber: String(x.number), orgName: String(x.org_name), orderNumber: (x.order_number as string | null) ?? null,
    at: new Date((x.paid_at ?? x.created_at) as string), paidPaise: x.paid == null ? null : n(x.paid), status: String(x.status) }));
  const collected = rows.reduce((t, r) => t + r.feePaise, 0);
  const paid = claims.reduce((t, c) => t + (c.paidPaise ?? 0), 0);
  const open = claims.filter((c) => c.paidPaise == null && c.status !== "resolved" && c.status !== "closed");
  const ym = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
  const m = new Map<string, { collectedPaise: number; claimsPaidPaise: number }>();
  for (const r of rows) { const k = ym(r.at); const v = m.get(k) ?? { collectedPaise: 0, claimsPaidPaise: 0 }; v.collectedPaise += r.feePaise; m.set(k, v); }
  for (const c of claims) if (c.paidPaise) { const k = ym(c.at); const v = m.get(k) ?? { collectedPaise: 0, claimsPaidPaise: 0 }; v.claimsPaidPaise += c.paidPaise; m.set(k, v); }
  return {
    collectedPaise: collected, gstPaise: rows.reduce((t, r) => t + r.gstPaise, 0), claimsPaidPaise: paid, balancePaise: collected - paid,
    shipments: rows.length, invoiceCoveredPaise: rows.reduce((t, r) => t + r.invoicePaise, 0), claimsPaid: claims.filter((c) => c.paidPaise != null).length,
    claimsOpen: open.length, rows, claims,
    months: [...m].sort((a, b) => b[0].localeCompare(a[0])).map(([month, v]) => ({ month, ...v })),
  };
}
