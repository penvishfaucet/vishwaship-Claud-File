import { Fragment } from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { after } from "next/server";
import { kickJobsIfIdle } from "@/server/jobs/kick";
import { PortalShell } from "@/components/portal/PortalShell";
import { exitCustomerView, switchPortalView } from "@/server/admin/impersonate";
import { customerLogout } from "@/server/auth/actions";
import { portalContext } from "@/server/portal/context";
import { CONTENT_KEYS, t } from "@/server/content";
import { MODULES } from "@/lib/modules";
import { NAV_LABEL_DEFAULTS } from "@/components/portal/nav";
import { resolveFeatures } from "@/server/features";
import { LiteProvider } from "@/components/portal/lite/Lite";
import { desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { KycReminder } from "@/components/portal/KycReminder";
import { KycRunBar } from "@/components/portal/KycRunBar";
import { ChristmasGreeting } from "@/components/portal/ChristmasGreeting";
import { NewYearGreeting } from "@/components/portal/NewYearGreeting";
import { currentFestival } from "@/lib/festive";
import { onboardingState } from "@/server/onboarding";
import { sha256 } from "@/server/security/crypto";
import { weightCounts } from "@/server/weight/courier-dispute";
import { pendingAcceptanceCount } from "@/server/store/ops";
import { lowStockCount } from "@/server/store/inventory";
import { readAvatar } from "@/server/portal/avatar";
import { accountPlanBadge } from "@/server/plans";
import { storeForOrg } from "@/server/store/service";
import { GrowthRunBar } from "@/components/site/Growth";
import { AppBeta } from "@/components/app/AppBeta";
import { redirect } from "next/navigation";
import { needsSignupDetails } from "@/server/auth/signup-details";
import { WalletDuePopup } from "@/components/portal/WalletDuePopup";
import { WalletHoldBanner } from "@/components/portal/WalletHoldBanner";
import { AgreementBanner } from "@/components/portal/AgreementBanner";
import { AgreementPopup } from "@/components/portal/AgreementPopup";
import { ApologyPopup } from "@/components/portal/ApologyPopup";
import { apologyFor } from "@/server/apology";
import { popupToShow } from "@/server/customer-popup";
import { CustomerPopup } from "@/components/portal/CustomerPopup";
import { AGREEMENT_VERSION } from "@/lib/client-agreement";
import { walletHoldSummary } from "@/server/wallet-hold";
import { WorkPill } from "@/components/sales360/WorkPill";

export const dynamic = "force-dynamic";

/** Accepted store orders still waiting for a label (sidebar badge). */
async function labelsToPrint(orgId: string) {
  const db = await getDb();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.storeOrders).where(sql`${schema.storeOrders.orgId} = ${orgId} and ${schema.storeOrders.status} = 'placed' and ${schema.storeOrders.acceptance} = 'accepted' and ${schema.storeOrders.stockState} <> 'deducted'
      and not exists (select 1 from shipments s where s.order_id = ${schema.storeOrders.shippingOrderId} and s.booking_status not in ('cancelled', 'failed') and s.status not in ('booked', 'pickup_pending', 'cancelled'))
      and (${schema.storeOrders.labelPrintedAt} is null or not exists (select 1 from shipments s where s.order_id = ${schema.storeOrders.shippingOrderId} and s.booking_status not in ('cancelled', 'failed') and s.status <> 'cancelled'))`);
  return n;
}

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  // keep tracking / emails moving even if the host paused the background loop (runs after the page is sent)
  after(() => kickJobsIfIdle());
  const ctx = await portalContext();
  const viewingAsAdmin = !!ctx.session.impersonatorId;
  const viewingAsFranchise = ctx.session.impersonatorKind === "franchise";
  // Owner 2026-12-29: "Customer view" of a staff session — the page as the customer sees it (only this bar on top is ours)
  const customerView = !!ctx.session.customerPreview;
  const db = await getDb();
  const orgId = ctx.org.id;
  // Speed (2026-12-17): everything below is asked side by side in two rounds, not one question after another
  const [[me], f] = await Promise.all([
    db.select({ mobile: schema.users.mobile }).from(schema.users).where(eq(schema.users.id, ctx.session.userId)),
    resolveFeatures(orgId),
  ]);
  // Sign-up details (mobile, business, parcels per day) are required once — Google / mobile-OTP sign-ups give them on /welcome/.
  if (!viewingAsAdmin && me && needsSignupDetails(me, ctx.org)) redirect("/welcome/");
  const storeOn = f.modules.online_store.enabled;
  const [earlyCod, labels, tk, ob, wc, storePending, storeLow, toPrint, store, hold, supportText, avatar, plan, pickupAsks, agreement, apologyDue, personal] = await Promise.all([
    import("@/server/early-cod").then((m) => m.earlyCodOffered(orgId)).catch(() => false),
    Promise.all(Object.keys(NAV_LABEL_DEFAULTS).filter((id) => `nav.${id}` in CONTENT_KEYS).map(async (id) => [id, await t(`nav.${id}`)])).then((x) => Object.fromEntries(x)),
    db.select({ id: schema.tickets.id, number: schema.tickets.number, subject: schema.tickets.subject, status: schema.tickets.status, createdAt: schema.tickets.createdAt,
      last: sql<string | null>`(select max(${schema.ticketMessages.createdAt}) from ${schema.ticketMessages} where ${schema.ticketMessages.ticketId} = ${schema.tickets.id})` })
      .from(schema.tickets).where(eq(schema.tickets.orgId, orgId)).orderBy(desc(schema.tickets.createdAt)).limit(30),
    onboardingState(orgId),
    weightCounts(orgId).catch(() => ({ open: 0, disputed: 0 })),
    storeOn ? pendingAcceptanceCount(orgId).catch(() => 0) : 0,
    storeOn ? lowStockCount(orgId) : 0,
    storeOn ? labelsToPrint(orgId).catch(() => 0) : 0,
    storeForOrg(orgId).catch(() => null),
    // Owner 2026-12-13: wallet below zero → new bookings on hold; banner with the amount, Recharge and the held orders
    walletHoldSummary(orgId).catch(() => null),
    Promise.all([t("portal.support.phone_label"), t("portal.support.phone"), t("portal.support.hours")]),
    readAvatar(ctx.session.userId),
    accountPlanBadge(orgId),
    // Owner 2026-12-17: Pickup Guarantee question waiting for an answer (only accounts with the module)
    f.modules.pickup_guarantee.enabled ? import("@/server/pickup-guarantee").then((m) => m.openQuestions(orgId)).then((q) => q.length).catch(() => 0) : 0,
    // Owner 2026-12-22: Client Services Agreement not signed yet
    import("@/server/client-agreement").then(async (m) => {
      const s = await m.agreementState(ctx.org);
      return { ...s, init: s.ask && !viewingAsAdmin ? await m.agreementInit(ctx.org, ctx.session.userId) : null };
    }).catch(() => null),
    apologyFor(orgId, viewingAsAdmin).catch(() => false),
    popupToShow(orgId, viewingAsAdmin).catch(() => null),
  ]);
  // Early COD is in the menu only for accounts it is offered to (never an account with a Shopify store): hidden, not locked
  const modules = { ...Object.fromEntries(MODULES.map((m) => [m.key, { enabled: f.modules[m.key].enabled, lockable: m.needsPlan }])),
    early_cod_offer: { enabled: earlyCod, lockable: false } };
  // Franchise Lite (owner 2026-12-26): the account's own margin on every rate it sees; null = off
  const lite = f.modules.franchise_lite.enabled ? await import("@/server/franchise-lite/service").then((m) => m.liteMargin(orgId)) : null;
  const tickets = { open: tk.filter((x) => !["resolved", "closed"].includes(x.status)).length, recent: tk.slice(0, 5).map((x) => ({ id: x.id, number: x.number, subject: x.subject, status: x.status, updatedAt: new Date(x.last ?? x.createdAt).toISOString() })) };
  const kycPending = ob.step !== "active";
  // reminder in the bell until KYC is approved (not stored: disappears by itself once approved)
  const kycAlert = kycPending ? [{ id: "kyc-reminder", title: ob.step === "review" ? "KYC under review — you can book shipments once it is approved" : "Complete KYC to ship your first parcel", href: ob.step === "profile" ? "/portal/onboarding/" : "/portal/kyc/", createdAt: new Date().toISOString() }] : [];
  const navBadges = { "store.dispatch": { n: toPrint, tone: "red" as const, title: `${toPrint} store order(s) waiting for a label` }, "store.inventory": { n: storeLow, tone: "red" as const, title: `${storeLow} store item(s) running low on stock` }, "store.orders": { n: storePending, tone: "red" as const, title: `${storePending} store order(s) waiting for you to accept` }, "tools.weight": wc.open ? { n: wc.open, tone: "red" as const, title: `${wc.open} weight discrepancy(ies) — check and dispute if wrong` } : { n: wc.disputed, tone: "green" as const, title: `${wc.disputed} dispute(s) under review` } };
  // shipping-only accounts (no online store yet): a running bar promoting the Growth Package
  const shippingOnly = !store;
  const festival = currentFestival();
  // one popup at a time: a personal message (owner 2026-12-26) first, then the apology, then the others
  const apology = apologyDue || !!personal;
  // Owner 2026-12-26: popup while the wallet is negative; one popup at a time, the apology and the agreement come first
  const showDue = !!hold?.due && !viewingAsAdmin && !apology && !agreement?.ask;
  const support = { label: supportText[0], phone: supportText[1], hours: supportText[2] };
  return (
    <PortalShell
      user={{ name: ctx.session.name, orgName: ctx.org.businessName, merchantId: ctx.org.merchantId, kycStatus: ctx.org.kycStatus, email: ctx.session.email, avatar, profileStep: ob.step, plan }}
      walletPaise={ctx.walletAvailable}
      credits={ctx.credits}
      tickets={tickets}
      unreadAlerts={[...kycAlert, ...ctx.alerts.map((a) => ({ id: a.id, title: a.title, href: a.href, createdAt: a.createdAt.toISOString() }))]}
      logout={viewingAsAdmin ? exitCustomerView : customerLogout}
      modules={modules}
      labels={labels}
      support={support}
      navBadges={navBadges}
    >
      {viewingAsAdmin && (
        <div className={`impersonation-bar${customerView ? " cust" : ""}`} role="status">
          <ShieldAlert size={18} aria-hidden />
          {viewingAsFranchise
            ? <span><b>Franchise view:</b> you are working for <b>{ctx.org.businessName}</b>. Bookings, labels, tickets and tracking work as usual; KYC, bank and courier accounts stay with the customer. Everything is recorded.</span>
            : customerView
            ? <span><b>Customer view:</b> this is what <b>{ctx.org.businessName}</b> sees. Courier partner, cost and profit are hidden. You are still logged in as staff: anything you do here is real and recorded.</span>
            : <span><b>Admin view:</b> you are logged in as <b>{ctx.org.businessName}</b> ({ctx.session.email ?? ctx.session.name}). Everything you do here is recorded in the audit log.</span>}
          {!viewingAsFranchise && (
            <form action={switchPortalView} className="view-switch" role="group" aria-label="View">
              <button name="view" value="admin" aria-pressed={!customerView}>Admin view</button>
              <button name="view" value="customer" aria-pressed={customerView}>Customer view</button>
            </form>
          )}
          <form action={exitCustomerView}><button className="btn btn-sm btn-navy">{viewingAsFranchise ? "Exit to Franchise" : "Exit to Admin"}</button></form>
        </div>
      )}
      {hold && <WalletHoldBanner v={{ blocked: hold.blocked, balancePaise: hold.balancePaise, duePaise: hold.duePaise, rechargeRupees: hold.rechargeRupees, shortPaise: hold.shortPaise, message: hold.message, deadline: hold.due?.moving.length ? hold.due.deadline : null, held: hold.held.map((h) => ({ id: h.id, orderNumber: h.orderNumber, totalPaise: h.totalPaise, cancelled: h.cancelled, cancelledAwb: h.cancelledAwb })) }} />}
      {showDue && hold?.due && <WalletDuePopup v={{ duePaise: hold.duePaise, rechargeRupees: hold.rechargeRupees, deadline: hold.due.deadline, over: hold.due.over, spell: hold.due.spell, moving: hold.due.moving,
        held: hold.held.map((h) => ({ id: h.id, orderNumber: h.orderNumber, totalPaise: h.totalPaise })) }} />}
      {pickupAsks > 0 && (
        <div className="card mb12 row wrap between" role="status" style={{ padding: "12px 16px", gap: 10 }}>
          <span><b>Did the courier collect your {pickupAsks === 1 ? "parcel" : `${pickupAsks} parcels`}?</b> <span className="small">If not, we will change the courier for you.</span></span>
          <Link className="btn btn-orange btn-sm" href="/portal/pickup-check/">Answer now</Link>
        </div>
      )}
      {agreement?.ask && (!viewingAsAdmin || customerView) && <AgreementBanner must={agreement.must} updated={!!agreement.latest} />}
      {!viewingAsAdmin && <CustomerPopup p={personal} />}
      {!viewingAsAdmin && <ApologyPopup show={apologyDue && !personal} name={ctx.session.name ?? ""} orgId={orgId} />}
      {/* one message at a time: the others follow once the apology is closed */}
      {!viewingAsAdmin && <AgreementPopup version={AGREEMENT_VERSION} init={agreement?.init ?? null} auto={!apology} must={!!agreement?.must} updated={!!agreement?.latest} sessionKey={sha256(ctx.session.sessionId).slice(0, 16)} />}
      {festival?.kind === "christmas" && <ChristmasGreeting name={ctx.session.name ?? ""} sessionKey={sha256(ctx.session.sessionId).slice(0, 16)} showScene={!viewingAsAdmin && !apology && !showDue} />}
      {festival?.kind === "newyear" && <NewYearGreeting name={ctx.session.name ?? ""} year={festival.year} firstLogin={festival.firstLogin} showStrip={festival.strip} userKey={sha256(ctx.session.userId).slice(0, 16)} sessionKey={sha256(ctx.session.sessionId).slice(0, 16)} showScene={!viewingAsAdmin && !apology && !showDue} />}
      {kycPending && !viewingAsAdmin && !apology && !showDue && <KycReminder step={ob.step as "profile" | "kyc" | "review" | "resubmit"} sessionKey={sha256(ctx.session.sessionId).slice(0, 16)} />}
      {kycPending && (!viewingAsAdmin || customerView) && <KycRunBar step={ob.step as "profile" | "kyc" | "review" | "resubmit"} />}
      {shippingOnly && (!viewingAsAdmin || customerView) && <GrowthRunBar portal href={f.modules.online_store.enabled ? "/portal/store/" : "/online-store/"} />}
      {f.modules.client_crm.enabled && !viewingAsFranchise && <WorkPill uid={ctx.session.userId} />}
      {!viewingAsAdmin && <AppBeta where="portal" />}
      {/* the key drops what a page already loaded (e.g. rates with our cost) when staff switch the view */}
      <Fragment key={customerView ? "customer" : "own"}><LiteProvider margin={lite}>{children}</LiteProvider></Fragment>
    </PortalShell>
  );
}
