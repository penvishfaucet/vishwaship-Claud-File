import Link from "next/link";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { FreeTrialNote } from "@/components/portal/FreeTrialNote";
import { NotificationTab } from "@/components/portal/NotificationTab";
import { getDb, schema } from "@/server/db/client";
import { orgFreeTrialWindow } from "@/server/free-trial";
import { eventIncluded, resolveFeatures } from "@/server/features";
import { creditCost, WA_EVENT_LABEL, whatsappMode } from "@/server/whatsapp/service";
import { CHANNELS, NOTIFY_EVENTS } from "@/server/notifications/events";
import { portalContext } from "@/server/portal/context";
import { ORG_SETTING_SCHEMAS } from "@/lib/org-settings";
import { orgSetting } from "@/server/couriers";
import { ReviewSettings } from "@/components/portal/ReviewSettings";
import { CartRecoverySettings } from "@/components/portal/CartRecoverySettings";
import { PromoSettings } from "@/components/portal/PromoSettings";
import { MARKETING_CREDITS } from "@/server/whatsapp/service";
import { DEFAULT_ON_WA } from "@/lib/journey-templates";

const LABEL: Record<string, string> = { email: "Email", sms: "SMS", whatsapp: "WhatsApp", webhook: "Webhook" };
/** The buyer's journey, in order: what the WhatsApp tab offers. */
const WA_JOURNEY_ORDER = ["order_placed", "pickup_pending", "picked_up", "in_transit", "out_for_delivery", "delivered", "cancelled", "review_request"] as const;

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const tab = (CHANNELS as readonly string[]).includes(sp.tab ?? "") ? sp.tab! : "email";
  const ctx = await portalContext();
  const db = await getDb();
  // Org settings override admin defaults (org_id null) within admin policy.
  const rows = await db.select().from(schema.notificationSettings)
    .where(and(eq(schema.notificationSettings.channel, tab), or(eq(schema.notificationSettings.orgId, ctx.org.id), isNull(schema.notificationSettings.orgId))));
  const pick = (event: string) => rows.find((r) => r.orgId === ctx.org.id && r.event === event) ?? rows.find((r) => r.orgId === null && r.event === event);
  const master = pick("*");
  const hasStore = tab === "whatsapp" ? !!(await db.select({ id: schema.stores.id }).from(schema.stores).where(eq(schema.stores.orgId, ctx.org.id)).limit(1))[0] : false;
  // WhatsApp: the buyer-journey messages that are really sent (each needs an approved template), 1 credit each;
  // Online Store accounts also get abandoned-cart recovery (marketing, 4 credits)
  const list: Array<{ key: string; label: string }> = tab === "whatsapp"
    ? [...WA_JOURNEY_ORDER.map((k) => ({ key: k, label: WA_EVENT_LABEL[k] })), ...(hasStore ? [{ key: "cart_recovery", label: `${WA_EVENT_LABEL.cart_recovery} (Online Store · ${MARKETING_CREDITS} credits)` }, { key: "store_promo", label: `${WA_EVENT_LABEL.store_promo} (Online Store · max 1 a week · ${MARKETING_CREDITS} credits)` }] : [])]
    : [...NOTIFY_EVENTS];
  const events = list.map((e) => {
    const r = pick(e.key);
    // WhatsApp order placed / picked up / out for delivery / delivered are on unless the account switched them off
    const byDefault = tab === "whatsapp" && (DEFAULT_ON_WA as readonly string[]).includes(e.key);
    return { key: e.key, label: e.label, enabled: r?.enabled ?? byDefault, updatedAt: r?.updatedAt?.toISOString() ?? null };
  });
  const review = tab === "whatsapp" ? ORG_SETTING_SCHEMAS.review_settings.parse((await orgSetting(ctx.org.id, "review_settings")) ?? {}) : null;
  const cartCfg = hasStore ? ORG_SETTING_SCHEMAS.cart_recovery.parse((await orgSetting(ctx.org.id, "cart_recovery")) ?? {}) : null;
  const promoCfg = hasStore ? ORG_SETTING_SCHEMAS.store_promo.parse((await orgSetting(ctx.org.id, "store_promo")) ?? {}) : null;
  const [endpoint] = tab === "webhook" ? await db.select().from(schema.webhookEndpoints).where(eq(schema.webhookEndpoints.orgId, ctx.org.id)) : [];
  const log = await db.select().from(schema.notificationDeliveries).where(and(eq(schema.notificationDeliveries.orgId, ctx.org.id), eq(schema.notificationDeliveries.channel, tab))).orderBy(desc(schema.notificationDeliveries.createdAt)).limit(20);
  const wa = tab === "whatsapp" ? {
    ofd: await eventIncluded(ctx.org.id, "whatsapp:out_for_delivery"),
    cod: await eventIncluded(ctx.org.id, "whatsapp:cod_confirmation"),
    plan: (await resolveFeatures(ctx.org.id)).plan,
    mode: await whatsappMode(),
    log: await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.orgId, ctx.org.id)).orderBy(desc(schema.whatsappMessages.createdAt)).limit(30),
  } : null;
  const freeWindow = wa ? await orgFreeTrialWindow(ctx.org.id) : null;
  return (
    <>
      <div className="page-h">
        <div><h1>Shipping Notification</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Messages sent to your buyer’s delivery number for each shipment event.</p></div>
        <div className="actions">
          <span className="pill2">Credit balance: <b>{ctx.credits.toLocaleString("en-IN")}</b></span>
          <Link className="btn btn-orange" href="/portal/billing/notification-credits/">Buy Credits</Link>
        </div>
      </div>
      <nav className="tabs" aria-label="Channels">
        {CHANNELS.map((c) => <Link key={c} href={`/portal/notifications/?tab=${c}`} className={tab === c ? "on" : ""}>{LABEL[c]}</Link>)}
        <Link href="/portal/notifications/cod/">COD Confirmation</Link>
      </nav>
      <FreeTrialNote orgId={ctx.org.id} credits={ctx.credits} perMessage={await creditCost("order_placed")} />
      {wa && (
        <section className="card mb12" style={{ padding: 14 }}>
          <div className="row between wrap" style={{ gap: 10 }}>
            <div className="small">
              <b>WhatsApp subscription</b>{" "}<span className={`chip ${wa.ofd || wa.cod ? "c-active" : "c-draft"}`}>{wa.ofd || wa.cod ? `Active${wa.plan ? ` · ${wa.plan.name}` : ""}` : "Not subscribed"}</span>
              <div className="muted mt8">Out for Delivery: <b>{wa.ofd ? "included" : "not in plan"}</b> · COD Confirmation: <b>{wa.cod ? "included" : "not in plan"}</b>{wa.mode === "demo" ? " · Demo mode (no provider connected; nothing is delivered)" : wa.mode === "unconfigured" ? " · Provider not connected yet" : ""}</div>
            </div>
            {!(wa.ofd && wa.cod) && <Link className="btn btn-orange btn-sm" href="/portal/upgrade/?module=whatsapp_notifications">Upgrade</Link>}
          </div>
        </section>
      )}
      <NotificationTab channel={tab} master={master?.enabled ?? tab === "whatsapp"} events={events} webhookUrl={endpoint?.url ?? ""} />
      {review && <ReviewSettings initial={review} hasStore={hasStore} />}
      {cartCfg && <CartRecoverySettings initial={cartCfg} credits={MARKETING_CREDITS} />}
      {promoCfg && <PromoSettings initial={promoCfg} credits={MARKETING_CREDITS} />}
      {wa ? (
        <section className="card p0 mt16">
          <h2 className="b small card-h" style={{ margin: 0 }}>WhatsApp message log</h2>
          {wa.log.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No WhatsApp messages yet.</p> : (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Time</th><th>Event</th><th>Recipient</th><th>Status</th><th>Buyer reply</th><th>Credits</th></tr></thead>
              <tbody>{wa.log.map((m) => <tr key={m.id}><td className="small">{m.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td><td className="small">{WA_EVENT_LABEL[m.event as keyof typeof WA_EVENT_LABEL] ?? m.event}{m.isDemo && <span className="chip c-draft" style={{ marginLeft: 6 }}>demo</span>}</td><td className="small mono">{m.recipientMasked}</td><td><span className={`chip ${m.status === "failed" ? "c-failed" : m.status === "skipped" ? "c-draft" : "c-active"}`}>{m.status}</span>{m.error && <div className="tiny muted">{m.error}</div>}</td><td className="small">{m.buyerResponse ? (m.buyerResponse === "confirm" ? "Confirm Order" : "Cancel Order") : "—"}</td><td>{m.creditsCharged}{freeWindow && m.creditsCharged === 0 && ["sent", "delivered", "read"].includes(m.status) && m.createdAt >= freeWindow.from && m.createdAt < freeWindow.until ? <span className="tiny muted"> · free month</span> : null}</td></tr>)}</tbody></table></div>
          )}
        </section>
      ) : <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>Delivery log</h2>
        {log.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No {LABEL[tab]} notifications sent yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Time</th><th>Event</th><th>Recipient</th><th>Status</th><th>Credits</th></tr></thead>
            <tbody>{log.map((l) => <tr key={l.id}><td className="small">{l.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td><td className="small">{l.event}</td><td className="small mono">{l.recipientMasked}</td><td><span className="chip c-pending">{l.status}</span></td><td>{l.creditsCharged}</td></tr>)}</tbody></table></div>
        )}
      </section>}
    </>
  );
}
