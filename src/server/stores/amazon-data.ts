import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";

/**
 * Amazon buyer details (Amazon Data Protection Policy: kept no longer than 30 days after delivery).
 * Only orders read from Amazon's API (source amazon + a connected store); files a seller uploads are the seller's own.
 * PIN, city, state, amounts, products and the Amazon order number stay: they are needed for billing and reports, and the
 * order number stops the same order being imported again.
 */
export const DELIVERED_KEEP_DAYS = 25; // five days spare in case a night's run fails
/** On its way, but no courier update for this long: treated as over. */
export const STUCK_KEEP_DAYS = 60;

const API_ORDER = "o.source = 'amazon' and o.external_store_id is not null";
const BLANK = (row: string) => `jsonb_build_object('name', 'Removed', 'mobile', '', 'line1', '', 'pincode', coalesce(${row}.consignee->>'pincode', ''), 'city', coalesce(${row}.consignee->>'city', ''), 'state', coalesce(${row}.consignee->>'state', ''), 'removed', true)`;

/** Nightly job. Returns how many orders were cleaned. */
export async function purgeAmazonBuyerData(now = new Date()): Promise<number> {
  const db = await getDb();
  const day = (n: number) => sql`${new Date(now.getTime() - n * 86_400_000).toISOString()}::timestamptz`;
  return db.transaction(async (tx) => {
    const r = (await tx.execute(sql`
      with last as (
        select o.id,
          max(s.delivered_at) as delivered,
          bool_or(s.booking_status in ('confirmed', 'pending', 'ambiguous') and s.status not in ('delivered', 'rto_delivered', 'cancelled', 'lost')) as moving,
          greatest(o.created_at, max(s.created_at), max(s.last_event_at)) as seen
        from orders o left join shipments s on s.order_id = o.id
        where ${sql.raw(API_ORDER)} and not (o.consignee ? 'removed')
        group by o.id
      )
      select id from last where not coalesce(moving, false) and coalesce(delivered, seen) < ${day(DELIVERED_KEEP_DAYS)}
        or coalesce(moving, false) and seen < ${day(STUCK_KEEP_DAYS)}`)) as unknown as { rows: Array<{ id: string }> };
    const ids = r.rows.map((x) => x.id);
    if (!ids.length) return 0;
    const list = sql.join(ids.map((i) => sql`${i}`), sql`, `);
    await tx.execute(sql`update orders o set consignee = ${sql.raw(BLANK("o"))}, buyer_gstin = null, meta = o.meta - 'altMobile' - 'billing' where o.id in (${list})`);
    const ship = sql`(select id from shipments where order_id in (${list}))`;
    await tx.execute(sql`update ndr_cases set request_payload = request_payload - 'line1' - 'mobile' - 'comments' - 'buyerSaid' - 'whatsapp' - 'aiCall' where shipment_id in ${ship} and request_payload is not null`);
    await tx.execute(sql`update email_logs set vars = '{}'::jsonb, retryable = false,
      to_email = case when to_kind = 'recipient' then 'removed' else to_email end,
      dedupe_key = case when to_kind = 'recipient' then null else dedupe_key end where shipment_id in ${ship}`);
    return ids.length;
  });
}

/**
 * Backups live 30 more days, so Amazon buyer details never go into them: the row written for these tables (alias t).
 * After a restore, open Amazon orders show no buyer address; the seller reads it in Amazon Seller Central.
 */
const OF_AMAZON = `t.shipment_id in (select s.id from public.shipments s join public.orders o on o.id = s.order_id where ${API_ORDER})`;
export const BACKUP_ROW: Record<string, string> = {
  orders: `case when t.source = 'amazon' and t.external_store_id is not null then (to_jsonb(t) || jsonb_build_object('consignee', ${BLANK("t")}, 'buyer_gstin', null, 'meta', t.meta - 'altMobile' - 'billing'))::text else row_to_json(t)::text end`,
  ndr_cases: `case when ${OF_AMAZON} then (to_jsonb(t) || jsonb_build_object('request_payload', t.request_payload - 'line1' - 'mobile' - 'comments' - 'buyerSaid' - 'whatsapp' - 'aiCall'))::text else row_to_json(t)::text end`,
  email_logs: `case when ${OF_AMAZON} then (to_jsonb(t) || jsonb_build_object('vars', '{}'::jsonb, 'retryable', false) || case when t.to_kind = 'recipient' then jsonb_build_object('to_email', 'removed', 'dedupe_key', null) else '{}'::jsonb end)::text else row_to_json(t)::text end`,
};
