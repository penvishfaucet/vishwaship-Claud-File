import { redirect } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { StoreConnections } from "@/components/portal/StoreConnections";
import { getDb, schema } from "@/server/db/client";
import { portalContext } from "@/server/portal/context";
import { requireFeature } from "@/server/features";
import { amazonAppConfig } from "@/server/stores/clients";
import { shopifyAppConfig } from "@/server/stores/shopify-app";

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ tab?: string; amazon?: string; amazon_error?: string; shopify?: string; shopify_error?: string; shop_msg?: string; woo?: string; success?: string; woo_error?: string }> }) {
  const sp = await searchParams;
  if (sp.tab === "api" || sp.tab === "webhooks") redirect("/portal/integrations/api/");
  const ctx = await portalContext();
  if (ctx.session.impersonatorKind === "franchise") (await import("next/navigation")).redirect("/portal/?franchise=blocked");
  await requireFeature(ctx.org.id, "store_channels");
  const db = await getDb();
  return (
    <>
      <div className="page-h"><div><h1>Order Channels</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Connect your store or marketplace once — new orders come into Orders → New automatically, ready to ship with our couriers.</p></div></div>
      {await (async () => {
        const conns = await db.select().from(schema.storeConnections).where(eq(schema.storeConnections.orgId, ctx.org.id));
        const ids = conns.map((c) => c.id);
        const logs = ids.length ? await db.select().from(schema.storeImportLog).where(inArray(schema.storeImportLog.connectionId, ids)).orderBy(desc(schema.storeImportLog.createdAt)).limit(100) : [];
        const wh = await db.select().from(schema.warehouses).where(and(eq(schema.warehouses.orgId, ctx.org.id), eq(schema.warehouses.active, true)));
        return <StoreConnections
          conns={conns.map((c) => ({ id: c.id, platform: c.platform, storeUrl: c.storeUrl, status: c.status, hint: c.credentialsHint, warehouseId: c.warehouseId, autoSync: c.autoSync, pushTracking: c.pushTracking, lastSyncAt: c.lastSyncAt?.toISOString() ?? null, lastError: c.lastError, defaultPackage: c.defaultPackage as { lengthCm: number; breadthCm: number; heightCm: number; weightKg: number } }))}
          logs={logs.map((l) => ({ id: l.id, connectionId: l.connectionId, name: l.externalOrderName, outcome: l.outcome, message: l.message, orderId: l.orderId, at: l.createdAt.toISOString() }))}
          warehouses={wh.map((w) => ({ id: w.id, label: `${w.label} — ${w.city} ${w.pincode}` }))}
          amazonOneClick={!!amazonAppConfig()}
          shopifyOneClick={!!shopifyAppConfig()}
          shopifyAppKey={shopifyAppConfig()?.clientId ?? null}
          notice={sp.shopify === "connected" ? { ok: `Shopify connected${sp.shop_msg ? ` — ${sp.shop_msg.slice(0, 120)}` : ""}. Your open orders are being imported now and new ones will follow automatically.` }
            : sp.shopify === "needs_pickup" ? { ok: "Shopify connected. Open the row below and choose a pickup address to start importing orders." }
            : sp.shopify_error ? { err: `Shopify: ${sp.shopify_error.slice(0, 200)}` }
            : sp.woo === "return" && sp.success === "1" ? { ok: "WooCommerce connected. Your Processing orders are being imported now and new ones will follow automatically." }
            : sp.woo === "return" ? { err: "WooCommerce: the connection was not approved. Click Connect WooCommerce again and choose Approve." }
            : sp.woo_error ? { err: `WooCommerce: ${sp.woo_error.slice(0, 200)}` }
            : sp.amazon === "connected" ? { ok: "Amazon connected. Click Sync now to bring in your unshipped Self Ship orders." } : sp.amazon_error ? { err: `Amazon: ${sp.amazon_error.slice(0, 200)}` } : undefined} />;
      })()}
    </>
  );
}
