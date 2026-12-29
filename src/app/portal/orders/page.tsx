import "@/styles/orders-v2.css";
import { customerLabelFormat } from "@/server/labels/formats";
import { eq } from "drizzle-orm";
import { OrdersView } from "@/components/portal/orders/OrdersView";
import { getDb, schema } from "@/server/db/client";
import { contentMap, type ContentKey } from "@/server/content";
import { orgSetting } from "@/server/couriers";
import { hasFeature } from "@/server/features";
import { filterOptions, listOrderRows, parseOrderFilters, tabCounts } from "@/server/orders/view";
import { portalContext } from "@/server/portal/context";
import { costsForShipments, isAdminView } from "@/server/finance/admin-view-costs";
import { missingPhotoCount } from "@/server/weight/parcel-photos";
import { getSetting } from "@/server/quotes/service";
import { OPTIONAL_COLUMNS, type OptionalColumn, type PrintFormat, PRINT_FORMATS, TAB_GROUPS } from "@/lib/order-view";

export const dynamic = "force-dynamic";

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const ctx = await portalContext();
  const db = await getDb();
  const [u] = await db.select({ prefs: schema.users.prefs }).from(schema.users).where(eq(schema.users.id, ctx.session.userId));
  const prefs = (u?.prefs ?? {}) as { ordersHidden?: string[]; ordersPageSize?: number };
  const f = parseOrderFilters({ ...sp, size: sp.size ?? (prefs.ordersPageSize ? String(prefs.ordersPageSize) : undefined) });
  const [counts, data, options, storeSync, tracking, sellerBoxes] = await Promise.all([
    tabCounts(ctx.org.id, f), listOrderRows(ctx.org.id, f, { withPartner: isAdminView(ctx.session) }), filterOptions(ctx.org.id), hasFeature(ctx.org.id, "store_channels"), hasFeature(ctx.org.id, "tracking"),
    hasFeature(ctx.org.id, "order_card_seller_boxes"), // on only for AK Superfast Courier Service (Admin → Customer → Features)
  ]);
  const keys = [
    ...TAB_GROUPS.flatMap((g) => g.tabs).map((t) => `portal.orders.tab.${t.key}`),
    ...TAB_GROUPS.filter((g) => g.title).map((_, i) => `portal.orders.group.${i}`),
    "portal.orders.cod_line", "portal.orders.international",
  ] as ContentKey[];
  // label size: customer's own default (Settings → Label) if it is one of the print sizes, else the Admin default
  const [labels, ownLabel, labelDefault] = await Promise.all([contentMap(keys), orgSetting<{ format?: string }>(ctx.org.id, "label_settings"), getSetting<PrintFormat>("orders_label_default", "a4_fit")]);
  const own = ownLabel?.format, adminDefault = labelDefault.value;
  const defaultLabel = customerLabelFormat(PRINT_FORMATS.some((p) => p.key === own) ? own : adminDefault);
  // Admin view only (staff "Login as customer", owner 2026-12-12): courier cost + profit on every order
  const costs = isAdminView(ctx.session) ? await costsForShipments(ctx.org.id, data.rows.map((r) => r.shipment?.id)).catch(() => ({})) : undefined;
  const missing = await missingPhotoCount(ctx.org.id).catch(() => 0);
  const hidden = (prefs.ordersHidden ?? []).filter((k): k is OptionalColumn => OPTIONAL_COLUMNS.some((c) => c.key === k));
  return (
    <OrdersView
      filters={f}
      counts={counts}
      rows={data.rows}
      total={data.total}
      options={options}
      hidden={hidden}
      labels={labels}
      features={{ storeSync, tracking, international: false, sellerBoxes }}
      defaultLabel={defaultLabel}
      walletPaise={ctx.walletAvailable}
      costs={costs}
      photosMissing={missing}
    />
  );
}
