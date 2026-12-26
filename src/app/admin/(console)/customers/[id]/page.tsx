import { HandoffCard } from "@/components/admin/HandoffCard";
import { AgreementCard } from "@/components/admin/AgreementCard";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { LogIn, Wallet } from "lucide-react";
import { KycDocPreview } from "@/components/admin/KycDocPreview";
import { PreviewQuote } from "@/components/admin/PreviewQuote";
import { signedLink } from "@/server/storage";
import { loginAsCustomer } from "@/server/admin/impersonate";
import { formatINR } from "@/lib/money";
import { StatusChip } from "@/lib/status";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { formatAddress } from "@/lib/company";
import { gstinState, stateName } from "@/lib/gst";
import { requireStaff } from "@/server/auth/session";
import { customerPopup, POPUP_MAX, removeCustomerPopup, sendCustomerPopup } from "@/server/customer-popup";
import { getDb, schema } from "@/server/db/client";
import { saveClientMargins } from "@/server/pricing/rules";
import { accountPriceList, activatePriceList, priceLists } from "@/server/pricing/price-lists";
import { accountPlanBadge, planBook, planPricing, setOrgPlanMode, setPlanActivated, setStaffPlan } from "@/server/plans";
import { PLAN_KEYS, PLAN_LABEL, PLANS_BEST_FIRST, PLANS_ON, isPlanKey } from "@/lib/plans";
import { RateBadge } from "@/components/RateBadge";
import { rateMargin } from "@/lib/account-rate";
import { accountRate } from "@/server/pricing/account-rates";
import { PlanBadge, PlanMedal } from "@/components/PlanBadge";
import { loadMarkupRows, nonKycRule } from "@/server/quotes/service";
import { baseUpliftFor, CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY, type MarkupRow, pickMarkup, withBaseUplift } from "@/server/pricing/engine";
import { withLedger } from "@/server/ledger/db-store";
import { credit, debit } from "@/server/ledger/wallet";
import { newId } from "@/server/util/ids";
import { MODULES } from "@/lib/modules";
import { FeatureButtons, PlanControls } from "@/components/admin/FeatureControls";
import { resolveFeatures } from "@/server/features";
import { PassbookView } from "@/components/billing/PassbookView";
import { PASSBOOK_TYPES, type PassbookType, passbookHistory } from "@/server/passbook";
import { onboardingState, STEP_TEXT } from "@/server/onboarding";
import { adminOrderRows, parseOrderFilters, tabCounts } from "@/server/orders/view";
import { orderStatusText } from "@/lib/order-view";
import { orgSetting } from "@/server/couriers";
import { PnlShipmentTable, PnlSummary } from "@/components/admin/PnlViews";
import { pnlByOrg, pnlShipments } from "@/server/finance/pnl";
import { OWN_ACCOUNTS_KEY, ownAccountIds } from "@/server/finance/own-accounts";
import { setShiporaAccess, shiporaOrgIds } from "@/server/quotes/restricted";
import { pnlPresets, pnlRange } from "@/server/finance/pnl-range";

const TABS = ["overview", "shipments", "wallet", "pnl", "kyc", "pricing", "features", "notifications"] as const;
const TAB_LABEL: Record<(typeof TABS)[number], string> = { overview: "Overview", shipments: "Shipments", wallet: "Wallet & Passbook", pnl: "Profit & Loss", kyc: "KYC & Billing", pricing: "Pricing", features: "Features", notifications: "Notifications" };
const KYC_LABEL: Record<string, string> = { not_started: "KYC not started", pending: "KYC under review", approved: "KYC approved", changes_requested: "KYC changes needed", rejected: "KYC rejected" };
const KYC_CHIP: Record<string, string> = { approved: "c-active", pending: "c-pending", changes_requested: "c-awaiting_customer", rejected: "c-failed", not_started: "c-draft" };
const TONE_CHIP: Record<string, string> = { green: "c-delivered", red: "c-ndr", blue: "c-in_transit", orange: "c-out_for_delivery", amber: "c-pending", gray: "c-cancelled" };
const day = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—");
const ALL_TIME = { from: "2020-01-01" };

export default async function CustomerDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; msg?: string; from?: string; to?: string; type?: string; q?: string; page?: string; kycmsg?: string; kycerr?: string; mailmsg?: string; mailerr?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const tab = TABS.find((t) => t === sp.tab) ?? "overview";
  const s = await requireStaff("customers.read");
  const db = await getDb();
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, id));
  if (!org) notFound();
  const [wallet] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, id));
  const markupRows = await loadMarkupRows();
  const ownRule = (rows: MarkupRow[], key: string) => rows.filter((r) => r.orgId === id && r.provider === key && !r.clearedAt && r.effectiveFrom <= new Date()).sort((a, b) => b.version - a.version)[0];
  const ov = ownRule(markupRows, GLOBAL_MARKUP_KEY);
  const [pb, planP] = tab === "pricing" ? await Promise.all([planBook(id, markupRows), planPricing(id)]) : [null, null];
  const [allLists, onList] = tab === "pricing" ? await Promise.all([priceLists(), accountPriceList(id)]) : [[], null];
  const pick = tab === "pricing" ? await (await import("@/server/quotes/service")).partnerPickSetting() : null;
  /** Owner 2026-12-11: the most-profitable-partner pick for this account (Admin → Pricing has the full list). */
  const allinState = tab === "pricing" ? await (async () => {
    const m = await import("@/server/pricing/allin"); const { allinIncludes } = await import("@/lib/allin");
    const plans = (await m.allinPlans()).filter((p) => Object.keys(p.cells).length).map((p) => ({ id: p.id!, name: p.name!, sub: `${p.config.marginBps / 100}% · ${allinIncludes(p.config)}` }));
    const planId = await m.allinPlanOf(id);
    return { on: await m.allinOn(id), plans, planId, planName: plans.find((p) => p.id === planId)?.name ?? "Flat All-in", ready: plans.length > 0 };
  })() : null;
  /** Flat All-in plan (owner 2026-12-18): one all-India price, COD + RTO included (Admin → Pricing → Flat All-in plan). */
  async function toggleAllin(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const on = fd.get("on") === "1";
    const planId = String(fd.get("planId") ?? "") || undefined;
    let msg: string;
    try {
      const m = await import("@/server/pricing/allin");
      await m.setAllinPlan(id, on, st.userId, planId);
      const card = await m.allinCard(await m.allinPlanOf(id));
      msg = on ? `Flat plan "${card.name}" is on: B2C forward bookings up to 10 kg pay its one all-India price per courier (${(await import("@/lib/allin")).allinIncludes(card.config)}).` : "Flat plan is off: this customer's normal price list applies again.";
    }
    catch (e) { msg = (e as Error).message; }
    revalidatePath(`/admin/customers/${id}/`);
    redirect(`/admin/customers/${id}/?tab=pricing&msg=${encodeURIComponent(msg)}#allin`);
  }
  async function togglePartnerPick(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const on = fd.get("on") === "1";
    await (await import("@/server/quotes/service")).savePartnerPick({ orgId: id, on }, st.userId);
    revalidatePath(`/admin/customers/${id}/`);
    redirect(`/admin/customers/${id}/?tab=pricing&msg=${encodeURIComponent(on ? "Most profitable partner is on for this customer." : "Most profitable partner is off for this customer.")}`);
  }

  /** Activate one of the owner's price lists on this account (Admin → Pricing → Price lists). */
  async function activateList(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const listId = String(fd.get("list") ?? "");
    let msg: string;
    try { const r = await activatePriceList(id, listId, st.userId); msg = r.kind === "flat" ? `Flat rate plan "${r.name}" is active for this customer — B2C forward bookings, the calculator and rate PDF use its Flat rates now.` : `Price list "${r.name}" is active for this customer — calculator, booking and rate PDF use it now.`; }
    catch (e) { msg = (e as Error).message; }
    revalidatePath(`/admin/customers/${id}/`);
    redirect(`/admin/customers/${id}/?tab=pricing&msg=${encodeURIComponent(msg)}`);
  }
  const providerMargins = CLIENT_MARGIN_PROVIDERS.map((p) => {
    // Shipmozo B2B / B2C were one "shipmozo" % before (owner 2026-12-04): that saved % shows in both boxes until saved
    const own = ownRule(markupRows, p.key) ?? (p.adapter !== p.key ? ownRule(markupRows, p.adapter) : undefined);
    return { ...p, own, effective: pickMarkup(markupRows, p.adapter, p.mode, id, new Date(), planP), standard: pickMarkup(markupRows, p.adapter, p.mode, null, new Date(), planP), upliftBps: baseUpliftFor(p.adapter, p.mode) };
  });
  const totalPct = (adapter: string, mode: string, bps: number) => withBaseUplift(adapter, { bps, source: "global", ruleId: "", ruleVersion: 0 }, mode).bps / 100;

  /** Bronze / Silver / Gold / Platinum per shipment, or the old Standard prices (one price, no plan choice). */
  async function savePlanMode(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const mode = String(fd.get("mode")) === "standard" ? "standard" as const : "plans" as const;
    await setOrgPlanMode(id, mode, st.userId);
    redirect(`/admin/customers/${id}/?tab=pricing&msg=${encodeURIComponent(mode === "plans" ? "Customer is on Bronze / Silver / Gold / Platinum plans." : "Customer is on Standard prices.")}`);
  }
  /** Owner 2026-12-04: set the account's plan — open without the recharge, shown as the customer's badge. */
  async function setPlan(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const plan = String(fd.get("plan"));
    if (!isPlanKey(plan)) redirect(`/admin/customers/${id}/?tab=pricing`);
    await setStaffPlan(id, plan, st.userId);
    redirect(`/admin/customers/${id}/?tab=pricing&msg=${encodeURIComponent(plan === "bronze" ? "Plan set to Bronze (no plan set by Admin)." : `${PLAN_LABEL[plan]} plan activated for this customer.`)}#plan`);
  }
  async function activatePlan(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const plan = String(fd.get("plan"));
    if (!isPlanKey(plan)) redirect(`/admin/customers/${id}/?tab=pricing`);
    const on = String(fd.get("on")) === "1";
    await setPlanActivated(id, plan, on, st.userId);
    redirect(`/admin/customers/${id}/?tab=pricing&msg=${encodeURIComponent(on ? `${PLAN_LABEL[plan]} activated without the recharge.` : `${PLAN_LABEL[plan]} manual activation removed.`)}`);
  }

  /** The client's own margin per provider (blank = the default), and optionally one margin for every provider. */
  async function saveOverride(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const wanted: Array<{ key: string; bps: number | null }> = [];
    for (const key of [GLOBAL_MARKUP_KEY, ...CLIENT_MARGIN_PROVIDERS.map((p) => p.key)]) {
      const raw = String(fd.get(`m-${key.replace(":", "_")}`) ?? "").trim();
      if (raw === "") { wanted.push({ key, bps: null }); continue; }
      const pct = Number(raw);
      if (!(pct >= 0 && pct <= 500)) redirect(`/admin/customers/${id}/?tab=pricing&msg=range`);
      wanted.push({ key, bps: Math.round(pct * 100) });
    }
    // the old one-for-both Shipmozo % is replaced by the B2B and B2C boxes (prefilled from it)
    wanted.push({ key: "shipmozo", bps: null });
    const changed = await saveClientMargins(id, wanted, st.userId);
    // the client's Rate Chart is rebuilt with the new margins
    await (await import("@/server/couriers")).saveOrgSetting(id, "price_list_cache", {});
    revalidatePath(`/admin/customers/${id}/`);
    const name = (k: string) => k === GLOBAL_MARKUP_KEY ? "All other providers" : CLIENT_MARGIN_PROVIDERS.find((p) => p.key === k)?.label ?? k;
    const said = changed.filter((k) => k !== "shipmozo").map((k) => { const w = wanted.find((x) => x.key === k); return `${name(k)} ${w?.bps == null ? "→ default" : `${w.bps / 100}%`}`; });
    redirect(`/admin/customers/${id}/?tab=pricing&msg=${encodeURIComponent(said.length ? `Margins saved: ${said.join(", ")}.` : "No change — the margins were already these.")}`);
  }
  async function adjust(fd: FormData) {
    "use server";
    const st = await requireStaff("finance.adjust");
    const amt = Math.round(Number(fd.get("amount")) * 100);
    const reason = String(fd.get("reason") ?? "").trim();
    const dir = String(fd.get("dir"));
    if (!(amt > 0) || reason.length < 5) redirect(`/admin/customers/${id}/?tab=wallet&msg=invalid`);
    const d = await getDb();
    const [w] = await d.select().from(schema.wallets).where(eq(schema.wallets.orgId, id));
    const key = `adj:${newId("adj")}`;
    try {
      await withLedger((store) => dir === "credit"
        ? credit(store, { walletId: w.id, amount: amt, kind: "adjustment_credit", idempotencyKey: key, refType: "staff", refId: st.userId, memo: `Adjustment: ${reason}` })
        : debit(store, { walletId: w.id, amount: amt, kind: "adjustment_debit", idempotencyKey: key, refType: "staff", refId: st.userId, memo: `Adjustment: ${reason}` }));
    } catch { redirect(`/admin/customers/${id}/?tab=wallet&msg=insufficient`); }
    await audit({ actorUserId: st.userId, actorKind: "staff", orgId: id, action: `wallet.${dir}_adjustment`, details: { amountPaise: amt, reason } });
    redirect(`/admin/customers/${id}/?tab=wallet&msg=adjusted`);
  }
  /** Owner 2026-12-26: a personal popup message to this customer only. */
  async function popup(fd: FormData) {
    "use server";
    const st = await requireStaff("customers.write");
    let msg = "Popup removed.";
    if (fd.get("remove")) await removeCustomerPopup(id);
    else {
      const r = await sendCustomerPopup(id, st.userId, String(fd.get("title") ?? ""), String(fd.get("body") ?? ""));
      if (!r.ok) redirect(`/admin/customers/${id}/?msg=${encodeURIComponent(r.message)}`);
      msg = r.message;
    }
    await audit({ actorUserId: st.userId, actorKind: "staff", orgId: id, action: fd.get("remove") ? "customer.popup_removed" : "customer.popup_sent", details: { title: String(fd.get("title") ?? "").slice(0, 80) } });
    redirect(`/admin/customers/${id}/?msg=${encodeURIComponent(msg)}`);
  }
  async function setStatus(fd: FormData) {
    "use server";
    const st = await requireStaff("customers.write");
    const status = String(fd.get("status")) === "suspended" ? "suspended" : "active";
    await (await getDb()).update(schema.orgs).set({ status }).where(eq(schema.orgs.id, id));
    await audit({ actorUserId: st.userId, actorKind: "staff", orgId: id, action: `customer.${status}` });
    redirect(`/admin/customers/${id}/`);
  }

  /** Own account: the owner's own business. Works normally but is left out of the Admin dashboard and P&L totals. */
  async function setOwn(fd: FormData) {
    "use server";
    const st = await requireStaff("customers.write");
    const on = String(fd.get("own")) === "1";
    const ids = new Set(await ownAccountIds());
    if (on) ids.add(id); else ids.delete(id);
    const value = [...ids];
    await (await getDb()).insert(schema.pricingSettings).values({ key: OWN_ACCOUNTS_KEY, value })
      .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
    await audit({ actorUserId: st.userId, actorKind: "staff", orgId: id, action: on ? "customer.own_account_on" : "customer.own_account_off" });
    revalidatePath("/admin/");
    redirect(`/admin/customers/${id}/`);
  }
  const isOwn = (await ownAccountIds()).includes(id);

  /** Shipora X rates: off for everyone until the owner switches them on for a (bulk) customer. */
  async function setShipora(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const on = String(fd.get("on")) === "1";
    await setShiporaAccess(id, on);
    await audit({ actorUserId: st.userId, actorKind: "staff", orgId: id, action: on ? "pricing.shipora_on" : "pricing.shipora_off" });
    redirect(`/admin/customers/${id}/?tab=pricing`);
  }
  const shiporaOn = (await shiporaOrgIds()).includes(id);

  /** Flat plan: B2C forward bookings pay the customer's all-India Flat rate (Rate Chart), never below courier cost. */
  async function setFlatPlan(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const on = String(fd.get("on")) === "1";
    const { saveOrgSetting } = await import("@/server/couriers");
    await saveOrgSetting(id, "flat_plan", { enabled: on, at: new Date().toISOString() }, st.userId);
    await audit({ actorUserId: st.userId, actorKind: "staff", orgId: id, action: on ? "pricing.flat_plan_on" : "pricing.flat_plan_off" });
    // the Flat prices come from the customer's B2C Rate Chart: build it now (in the background) so bookings can use it
    if (on) void (await import("@/server/price-list")).priceList(id, true, "B2C").catch((e) => console.error("[flat-plan] rate chart", (e as Error).message));
    redirect(`/admin/customers/${id}/?tab=pricing`);
  }
  /** Approve KYC manually, without documents (owner 2026-12-01). Sends the KYC-approved email + WhatsApp. */
  async function approveKyc(fd: FormData) {
    "use server";
    const st = await requireStaff("kyc.review");
    const { approveKycManually } = await import("@/server/kyc-approval");
    const r = await approveKycManually(id, st.userId, String(fd.get("note") ?? "").trim());
    redirect(`/admin/customers/${id}/?tab=kyc&${new URLSearchParams(r.ok ? { kycmsg: r.message } : { kycerr: r.message }).toString()}`);
  }
  /** Customer → Send email (owner 2026-12-01): "KYC approved" email, or the best-rates offer with their rate calculator. */
  async function emailKyc(fd: FormData) {
    "use server";
    const st = await requireStaff("kyc.review");
    const { sendKycApprovedEmail } = await import("@/server/kyc-approval");
    let r: { ok: boolean; message: string };
    try { r = await sendKycApprovedEmail({ ...(await mailInput(id, fd)), staffId: st.userId, orgId: id }); } catch (e) { r = { ok: false, message: `Could not send: ${(e as Error).message}`.slice(0, 200) }; }
    redirect(mailBack(id, r));
  }
  async function emailOffer(fd: FormData) {
    "use server";
    const st = await requireStaff("pricing.write");
    const { sendRateList } = await import("@/server/rate-list-email");
    const { marginFromForm } = await import("@/server/franchise-rates/links");
    const marginBps = marginFromForm(fd.get("margin"));
    let r: { ok: boolean; message: string };
    try { r = await sendRateList({ ...(await mailInput(id, fd)), marginBps, staffId: st.userId, offer: true, orgId: id }); } catch (e) { r = { ok: false, message: `Could not send: ${(e as Error).message}`.slice(0, 200) }; }
    redirect(mailBack(id, r));
  }
  const flatOn = !!(await (await import("@/server/couriers")).orgSetting<{ enabled?: boolean }>(id, "flat_plan"))?.enabled;

  const nk = await nonKycRule(id);
  const perms = { docs: can(s.role, "kyc.documents.read"), wallet: can(s.role, "finance.read"), adjust: can(s.role, "finance.adjust"), ship: can(s.role, "shipments.read") };
  const ob = await onboardingState(id);
  const users = await db.select().from(schema.users).where(and(eq(schema.users.orgId, id), eq(schema.users.kind, "customer"))).orderBy(asc(schema.users.createdAt));
  const allF = parseOrderFilters({ ...ALL_TIME, customer: id });
  const sc = await tabCounts(null, { ...allF, tab: "all" });
  const [{ n: cancelled }] = await db.select({ n: count() }).from(schema.shipments).where(and(eq(schema.shipments.orgId, id), eq(schema.shipments.status, "cancelled")));
  const [{ n: shipCount }] = await db.select({ n: count() }).from(schema.shipments).where(eq(schema.shipments.orgId, id));
  const [rc] = await db.select({ n: count(), credited: sql<number>`coalesce(sum(case when ${schema.recharges.status} = 'credited' then ${schema.recharges.amountPaise} else 0 end), 0)::bigint` }).from(schema.recharges).where(eq(schema.recharges.orgId, id));
  const avail = wallet ? wallet.postedPaise - wallet.reservedPaise : 0;
  const shipLink = (extra: Record<string, string> = {}) => `/admin/shipments/?${new URLSearchParams({ customer: id, ...ALL_TIME, ...extra })}`;
  const badge = await accountPlanBadge(id);
  const rate = await accountRate(id);
  const addr = (org.address ?? {}) as { line1?: string; line2?: string; city?: string; state?: string; pincode?: string };
  return (
    <>
      <div className="page-h cu-head">
        <div><Link className="small link-navy" href="/admin/customers/">← Customers</Link><h1>{org.businessName}</h1>
          <div className="row wrap" style={{ gap: 6, marginTop: 4 }}><span className="small">Merchant ID <b className="mono">{org.merchantId}</b></span><span className="tiny muted mono">{org.id}</span><span className={`chip ${org.status === "active" ? "c-active" : "c-cancelled"}`}>{org.status === "active" ? "Active" : "Suspended"}</span><span className={`chip ${KYC_CHIP[org.kycStatus] ?? "c-pending"}`}>{KYC_LABEL[org.kycStatus] ?? org.kycStatus}</span>{ob.step !== "active" && <span className="chip c-pending">Onboarding: {STEP_TEXT[ob.step].title}</span>}{rate && <Link href={`/admin/customers/${id}/?tab=pricing#price-list`} style={{ textDecoration: "none" }}><RateBadge rate={rate} /></Link>}{badge && <Link href={`/admin/customers/${id}/?tab=pricing#plan`} title="Customer's plan — change it in Pricing"><PlanBadge plan={badge} size="sm" /></Link>}{shiporaOn && <span className="chip c-active">Shipora X rates on</span>}{isOwn && <span className="chip c-draft" title="Left out of the Admin dashboard and Profit & Loss totals">Own account · not in P&amp;L</span>}</div>
        </div>
        <div className="actions">
          {can(s.role, "customers.write") && <form action={setStatus}><input type="hidden" name="status" value={org.status === "active" ? "suspended" : "active"} /><button className="btn btn-sm btn-outline">{org.status === "active" ? "Suspend" : "Activate"}</button></form>}
          {can(s.role, "customers.write") && <form action={setOwn}><input type="hidden" name="own" value={isOwn ? "0" : "1"} /><button className="btn btn-sm btn-outline" title={isOwn ? "Count this customer in the dashboard and P&L again" : "Your own business: leave it out of the dashboard and P&L totals"}>{isOwn ? "Count in P&L" : "Mark as own account"}</button></form>}
          {can(s.role, "customers.impersonate") && <form action={loginAsCustomer}><input type="hidden" name="orgId" value={org.id} /><button className="btn btn-sm btn-orange"><LogIn size={14} /> Login as customer</button></form>}
        </div>
      </div>
      {rate && <p className="small muted mb12">Active rates: <b>{rate.label}</b>{can(s.role, "pricing.read") ? ` · margin ${rateMargin(rate)}` : ""}{rate.since ? ` · since ${day(new Date(rate.since))}` : ""}{rate.extras.length ? ` · ${rate.extras.join(" · ")}` : ""}</p>}
      <div className="cu-sum mb12" aria-label="Summary">
        {perms.wallet && <Link className="cu-fig" href={`/admin/customers/${id}/?tab=wallet`}><span><Wallet size={13} aria-hidden /> Wallet balance</span><b>{formatINR(avail)}</b><small>{wallet?.reservedPaise ? `${formatINR(wallet.reservedPaise)} on hold · ` : ""}Passbook →</small></Link>}
        <Link className="cu-fig" href={shipLink()}><span>Shipments</span><b>{Number(shipCount).toLocaleString("en-IN")}</b><small>{sc.all.toLocaleString("en-IN")} orders · all time →</small></Link>
        <Link className="cu-fig" href={shipLink({ tab: "in_transit" })}><span>In transit</span><b>{(sc.in_transit + sc.out_for_delivery).toLocaleString("en-IN")}</b><small>incl. out for delivery</small></Link>
        <Link className="cu-fig" href={shipLink({ tab: "delivered" })}><span>Delivered</span><b>{sc.delivered.toLocaleString("en-IN")}</b><small>&nbsp;</small></Link>
        <Link className="cu-fig" href={shipLink({ tab: "ndr" })}><span>NDR / RTO</span><b>{(sc.ndr + sc.rto_in_transit + sc.rto_delivered).toLocaleString("en-IN")}</b><small>{Number(cancelled)} cancelled</small></Link>
        {perms.wallet && <Link className="cu-fig" href={`/admin/recharges/?org=${id}`}><span>Recharges</span><b>{Number(rc.n).toLocaleString("en-IN")}</b><small>{formatINR(Number(rc.credited))} credited</small></Link>}
      </div>
      {/* Owner 2026-12-13: wallet below zero → new bookings held until the customer recharges (src/server/wallet-hold.ts) */}
      <NegativeWalletStrip orgId={id} postedPaise={wallet?.postedPaise ?? 0} write={can(s.role, "modules.manage")} />
      <nav className="tabs">{TABS.filter((t) => (t !== "wallet" || perms.wallet) && (t !== "pnl" || can(s.role, "shipments.cost.read"))).map((t) => <Link key={t} href={`/admin/customers/${id}/?tab=${t}`} className={tab === t ? "on" : ""} aria-current={tab === t ? "page" : undefined}>{TAB_LABEL[t]}</Link>)}</nav>
      {sp.msg && <p className={sp.msg === "saved" || sp.msg === "adjusted" || sp.msg.includes(" ") ? "small t-credit mb12" : "small err mb12"} role="status">{{ nouser: "This customer has no active login user to open.", saved: "Pricing saved.", adjusted: "Wallet adjusted.", range: "Enter 0–500%.", invalid: "Enter an amount and a reason (5+ chars).", insufficient: "Insufficient balance for that debit." }[sp.msg] ?? ""}</p>}

      {tab === "overview" && <Overview mail={{ kyc: can(s.role, "kyc.review") ? emailKyc : null, offer: can(s.role, "pricing.write") ? emailOffer : null, msg: sp.mailmsg, err: sp.mailerr, staffEmail: s.email }} org={org} addr={addr} users={users} showFull={perms.docs} markup={nk ? `${nk.bps / 100}% (non-KYC margin until KYC is approved)` : providerMargins.map((p) => `${p.label} ${p.effective.bps / 100}%${p.effective.source === "customer_override" ? " (own)" : ""}`).join(" · ")} />}
      {tab === "overview" && can(s.role, "customers.write") && <PopupCard orgId={id} action={popup} />}
      {tab === "shipments" && <ShipmentsTab orgId={id} />}
      {tab === "wallet" && perms.wallet && (
        <>
          {perms.adjust && (
            <details className="card mb12" style={{ padding: 14 }}>
              <summary className="small b">Post a wallet adjustment</summary>
              <form action={adjust} className="row wrap mt8" style={{ gap: 8, alignItems: "end" }}>
                <div className="field"><label htmlFor="dir">Type</label><select id="dir" name="dir" className="select"><option value="credit">Credit</option><option value="debit">Debit</option></select></div>
                <div className="field"><label htmlFor="amt">Amount (₹)</label><input id="amt" name="amount" type="number" step="0.01" min="0.01" className="input" required /></div>
                <div className="field" style={{ flex: 1, minWidth: 200 }}><label htmlFor="rsn">Reason (audited)</label><input id="rsn" name="reason" className="input" required minLength={5} /></div>
                <button className="btn btn-navy">Post adjustment</button>
              </form>
            </details>
          )}
          <WalletTab orgId={id} sp={sp} balance={{ availablePaise: avail, postedPaise: wallet?.postedPaise ?? 0, reservedPaise: wallet?.reservedPaise ?? 0 }} />
        </>
      )}
      {tab === "pnl" && can(s.role, "shipments.cost.read") && <PnlTab orgId={id} sp={sp} />}
      {tab === "kyc" && <AgreementCard orgId={id} />}
      {tab === "kyc" && <HandoffCard orgId={id} />}
      {tab === "kyc" && <KycBilling orgId={id} org={org} showDocs={perms.docs} reasons={ob.reasons} canApprove={can(s.role, "kyc.review")} canBill={can(s.role, "finance.adjust")} approve={approveKyc} msg={sp.kycmsg} err={sp.kycerr} />}
      {tab === "pricing" && (
        <>
        {pick && <section className="card mb16" style={{ padding: 18 }} id="partner-pick">
          <div className="row between wrap" style={{ gap: 12, alignItems: "center" }}>
            <div style={{ maxWidth: 640 }}>
              <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Most profitable partner: {pick.all || pick.orgIds.includes(id) ? <span className="chip c-active">On{pick.all ? " (all accounts)" : ""}</span> : <span className="chip c-draft">Off</span>}</h2>
              <p className="small muted" style={{ margin: "6px 0 0" }}>On: when the same courier service comes from more than one courier partner, this customer sees only the one that earns Vishwaship the most. Prices are not changed.</p>
            </div>
            {can(s.role, "pricing.write") && !pick.all && (
              <form action={togglePartnerPick}><input type="hidden" name="on" value={pick.orgIds.includes(id) ? "0" : "1"} /><button className="btn btn-outline">{pick.orgIds.includes(id) ? "Switch off" : "Switch on"}</button></form>
            )}
          </div>
        </section>}
        {allinState && <section className="card mb16" style={{ padding: 18 }} id="allin">
          <div className="row between wrap" style={{ gap: 12, alignItems: "center" }}>
            <div style={{ maxWidth: 640 }}>
              <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Flat plan: {allinState.on ? <><span className="chip c-active">On</span> <span className="b">{allinState.planName}</span></> : <span className="chip c-draft">Off</span>}</h2>
              <p className="small muted" style={{ margin: "6px 0 0" }}>One Vishwaship price for all of India per courier and weight (Surface and Express), from a Flat plan in Admin → Pricing → Flat plans (each plan has its own profit % and COD / RTO included or separate). B2C forward bookings up to 10 kg; heavier parcels use the price list below. While it is on, it replaces the price list, Flat plan and Forward + RTO plan for those bookings.</p>
            </div>
            {can(s.role, "pricing.write") && allinState.ready && (
              <form action={toggleAllin} className="row wrap" style={{ gap: 8, alignItems: "end" }}>
                <input type="hidden" name="on" value="1" />
                <div className="field"><label htmlFor="allin-plan">Plan</label>
                  <select id="allin-plan" name="planId" className="input" defaultValue={allinState.planId}>{allinState.plans.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sub})</option>)}</select></div>
                <button className="btn btn-orange">{allinState.on ? "Change plan" : "Switch on"}</button>
              </form>
            )}
            {can(s.role, "pricing.write") && allinState.on && (
              <form action={toggleAllin}><input type="hidden" name="on" value="0" /><button className="btn btn-outline">Switch off</button></form>
            )}
            {!allinState.ready && !allinState.on && <span className="small muted">Work out the card first in Admin → Pricing.</span>}
          </div>
        </section>}
        <section className="card mb16" style={{ padding: 18 }} id="price-list">
          <div className="row between wrap" style={{ gap: 12, alignItems: "end" }}>
            <div style={{ maxWidth: 640 }}>
              <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Price list: {onList ? <span className="chip c-active">{onList.name}{onList.isDefault ? " (default)" : onList.kind === "flat" ? " · Flat rates" : ""}</span> : <span className="chip c-draft">Own margins</span>}</h2>
              <p className="small muted" style={{ margin: "6px 0 0" }}>Pick one of your price lists (Admin → Pricing → Price lists) and press Activate. This customer's calculator, booking and rate PDF use it at once; later changes to the list apply to them too. The default list = no own margins. A <b>Flat rate plan</b> switches this customer to Flat (all-India) rates — the same Flat rates as that plan&apos;s link PDF and calculator. Typing margins below by hand makes them “own margins”.</p>
            </div>
            {can(s.role, "pricing.write") && allLists.length > 0 && (
              <form action={activateList} className="row" style={{ gap: 8, alignItems: "end" }}>
                <div className="field"><label htmlFor="pl-pick">Price list</label>
                  <select id="pl-pick" name="list" className="input" defaultValue={onList?.id ?? allLists.find((l) => l.isDefault)?.id}>
                    <optgroup label="Zone-wise price lists">{allLists.filter((l) => l.kind !== "flat").map((l) => <option key={l.id} value={l.id}>{l.name}{l.isDefault ? " (default)" : ""}</option>)}</optgroup>
                    {allLists.some((l) => l.kind === "flat") && <optgroup label="Flat rate plans">{allLists.filter((l) => l.kind === "flat").map((l) => <option key={l.id} value={l.id}>{l.name} · Flat</option>)}</optgroup>}
                  </select></div>
                <button className="btn btn-orange">Activate</button>
              </form>
            )}
          </div>
        </section>
        {pb && PLANS_ON && (
          <section className="card mb16" style={{ padding: 18 }} id="plan">
            <div className="row between wrap" style={{ gap: 12, alignItems: "start" }}>
              <div style={{ maxWidth: 680 }}>
                <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Plan: {pb.mode === "standard" ? <span className="plan-badge plan-standard">Standard</span> : pb.offered ? <PlanBadge plan={pb.defaultPlan} /> : "one price"}</h2>
                <p className="small muted" style={{ margin: "6px 0 0" }}>
                  {pb.mode === "standard" ? "Standard: one price from the provider defaults in Admin → Pricing, no plan choice (accounts approved before plans started)."
                    : pb.offered ? "The customer sees all four prices (Bronze, Silver, Gold, Platinum) in the Rate Calculator and at booking, and picks one per shipment. The badge on their profile shows their best active plan."
                      : pb.personal ? "This client has their own % below, so they get one price — no plan choice." : "The Flat plan is on, so this client gets one price — no plan choice."}
                  {" "}Automatic bookings (bulk / API) use the best active plan: <b>{PLAN_LABEL[pb.defaultPlan]}</b>.
                </p>
              </div>
              {can(s.role, "pricing.write") && (
                <form action={savePlanMode}><input type="hidden" name="mode" value={pb.mode === "plans" ? "standard" : "plans"} /><button className="btn btn-sm btn-outline">{pb.mode === "plans" ? "Move to Standard prices" : "Put on the plans"}</button></form>
              )}
            </div>
            {can(s.role, "pricing.write") && (
              <div className="mt12">
                <div className="small b mb8">Set this customer&apos;s plan</div>
                <div className="plan-set" role="group" aria-label="Set plan">
                  {PLAN_KEYS.map((k) => {
                    const cur = (pb.staffPlan ?? "bronze") === k;
                    return <form key={k} action={setPlan}><input type="hidden" name="plan" value={k} /><button aria-pressed={cur} disabled={cur} title={cur ? `Set: ${PLAN_LABEL[k]}` : `Set ${PLAN_LABEL[k]} plan`}><PlanMedal plan={k} size={58} /></button></form>;
                  })}
                </div>
                <p className="tiny muted" style={{ margin: "6px 0 0" }}>The plan you set is open without the recharge and shows as the customer&apos;s badge. Bronze = no plan set by you. A plan the customer activated with a ₹{(pb.plans.platinum.rule.minRechargePaise / 100).toLocaleString("en-IN")}+ recharge stays active.{!pb.offered && pb.mode === "plans" && " This customer gets one price (own % or Flat plan below), so the plan applies only after that is removed."}</p>
              </div>
            )}
            <div className="tbl-wrap mt12"><table className="tbl"><thead><tr><th>Plan</th><th>Shipments booked</th><th>Condition</th><th>Status</th>{can(s.role, "pricing.write") && <th></th>}</tr></thead>
              <tbody>
                {PLANS_BEST_FIRST.map((k) => {
                  const p = pb.plans[k];
                  const free = p.rule.minRechargePaise <= 0;
                  return (
                    <tr key={k}>
                      <td><span className={`plan-badge plan-${k}`}>{p.label}</span></td>
                      <td>{p.used}</td>
                      <td className="small">{free ? "None" : `First ${p.rule.trialShipments}, then one recharge of ₹${(p.rule.minRechargePaise / 100).toLocaleString("en-IN")}`}</td>
                      <td className="small">{free ? "Always open" : p.activated ? <b className="t-credit">Active{p.activatedBy === "staff" ? " (by staff)" : " (recharge)"}</b> : p.canBook ? `${p.trialLeft} trial left` : <b className="err">Trial used — needs recharge</b>}</td>
                      {can(s.role, "pricing.write") && <td>{!free && p.activatedBy !== "recharge" && <form action={activatePlan}><input type="hidden" name="plan" value={k} /><input type="hidden" name="on" value={p.activatedBy === "staff" ? "0" : "1"} /><button className="btn btn-sm btn-outline">{p.activatedBy === "staff" ? "Remove activation" : "Activate without recharge"}</button></form>}</td>}
                    </tr>
                  );
                })}
              </tbody></table></div>
            <p className="tiny muted" style={{ margin: "8px 0 0" }}>Best single recharge: ₹{(pb.bestRechargePaise / 100).toLocaleString("en-IN")}. The client&apos;s own % below beats the plan for that provider. Plan margins are set in Admin → Pricing → Customer plans.</p>
          </section>
        )}
        <section className="card mb16" style={{ padding: 18 }}>
          <div className="row between wrap" style={{ gap: 12, alignItems: "center" }}>
            <div>
              <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Shipora X rates <span className={`chip ${shiporaOn ? "c-active" : "c-cancelled"}`} style={{ marginLeft: 6 }}>{shiporaOn ? "On" : "Off"}</span></h2>
              <p className="small muted" style={{ margin: "4px 0 0", maxWidth: 640 }}>{shiporaOn ? "This customer sees and can book Shipora X rates." : "Hidden from this customer. Switch on only for bulk clients — everyone else never sees Shipora X rates."}</p>
            </div>
            {can(s.role, "pricing.write") && <form action={setShipora}><input type="hidden" name="on" value={shiporaOn ? "0" : "1"} /><button className={`btn btn-sm ${shiporaOn ? "btn-outline" : "btn-orange"}`}>{shiporaOn ? "Turn off Shipora X" : "Turn on Shipora X"}</button></form>}
          </div>
        </section>
        <section className="card mb16" style={{ padding: 18 }}>
          <div className="row between wrap" style={{ gap: 12, alignItems: "center" }}>
            <div>
              <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Rate chart PDF</h2>
              <p className="small muted" style={{ margin: "4px 0 0", maxWidth: 680 }}>This customer’s own prices — with their margin — for B2C and B2B: Forward, RTO, Forward + RTO and Flat rate, ready to send or print. The first download can take up to a minute while live rates load.</p>
            </div>
            <a className="btn btn-sm btn-navy" href={`/api/admin/customers/${id}/rate-chart/`} download>Download PDF</a>
          </div>
        </section>
        <section className="card mb16" style={{ padding: 18 }}>
          <div className="row between wrap" style={{ gap: 12, alignItems: "center" }}>
            <div>
              <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Flat plan (All India) <span className={`chip ${flatOn ? "c-active" : "c-cancelled"}`} style={{ marginLeft: 6 }}>{flatOn ? "On" : "Off"}</span></h2>
              <p className="small muted" style={{ margin: "4px 0 0", maxWidth: 680 }}>{flatOn
                ? "B2C forward bookings are charged this customer's Flat rate for the courier and weight slab (up to 10 kg) — one price for every zone, plus COD charges. Never below the courier cost of the shipment. Heavier parcels, B2B and reverse stay zone-priced."
                : "Off: every booking is priced by zone. On: B2C forward bookings pay one all-India price per courier and weight slab — the customer's average over their own zone mix, never below courier cost."}</p>
            </div>
            {can(s.role, "pricing.write") && <form action={setFlatPlan}><input type="hidden" name="on" value={flatOn ? "0" : "1"} /><button className={`btn btn-sm ${flatOn ? "btn-outline" : "btn-orange"}`}>{flatOn ? "Turn off Flat plan" : "Turn on Flat plan"}</button></form>}
          </div>
        </section>
        <div className="split" style={{ gap: 16, alignItems: "start" }}>
          <section className="card" style={{ padding: 18 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Margin per provider (%)</h2>
            <p className="small muted" style={{ marginTop: 0 }}>This client's own margin per courier partner. Type the % in the box (e.g. 12 for 12%), then press <b>Save margins</b> — the rates are active for this client at once (from sign-up, before KYC approval too). A grey “default” box uses the Admin → Pricing default; clear a box to go back to it. A saved 0% counts. <b>Velocity</b> and <b>Shypfy B2B</b>: the rate gets {baseUpliftFor("velocity") / 100}% / {baseUpliftFor("shypfy", "B2B") / 100}% added first, then your % — ₹100 → ₹110 → +your % (so even a 0% client never costs us).</p>
            <form action={saveOverride} className="col" style={{ gap: 8 }}>
              <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Courier partner</th><th>Client's own %</th><th>Default</th><th>Charged now</th></tr></thead>
                <tbody>{providerMargins.map((p) => (
                  <tr key={p.key}>
                    <td className="small b"><label htmlFor={`m-${p.key.replace(":", "_")}`}>{p.label}</label>{p.upliftBps > 0 && <div className="tiny muted">rate +{p.upliftBps / 100}% first</div>}</td>
                    <td><input id={`m-${p.key.replace(":", "_")}`} name={`m-${p.key.replace(":", "_")}`} type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 150 }} defaultValue={p.own ? p.own.bps / 100 : ""} placeholder={`default ${p.standard.bps / 100}`} disabled={!can(s.role, "pricing.write")} /></td>
                    <td className="small">{p.standard.bps / 100}%</td>
                    <td className="small">{nk ? `${nk.bps / 100}% (non-KYC)` : `${p.effective.bps / 100}%`}{!nk && p.upliftBps > 0 && <div className="tiny muted">= {totalPct(p.adapter, p.mode, p.effective.bps)}% on the {p.label} rate</div>}</td>
                  </tr>
                ))}
                <tr>
                  <td className="small"><label htmlFor="m-all">All other providers / one % for all</label><div className="tiny muted">Used for providers left blank above</div></td>
                  <td><input id="m-all" name={`m-${GLOBAL_MARKUP_KEY}`} type="number" step="0.01" min="0" max="500" className="input" style={{ maxWidth: 150 }} defaultValue={ov ? ov.bps / 100 : ""} placeholder="not set" disabled={!can(s.role, "pricing.write")} /></td>
                  <td className="small muted" colSpan={2}>{ov ? `Saved v${ov.version}` : "Not set"}</td>
                </tr></tbody></table></div>
              {can(s.role, "pricing.write") ? <button className="btn btn-orange" style={{ alignSelf: "start" }}>Save margins</button> : <p className="small muted">You can view but not change pricing.</p>}
            </form>
          </section>
          <PreviewQuote defaultPct={(providerMargins[0].effective.bps) / 100} />
        </div>
        </>
      )}
      {tab === "features" && <FeaturesTab orgId={id} write={can(s.role, "modules.manage")} />}
      {tab === "notifications" && <p className="small muted">Customer channel settings and delivery logs: <Link className="link" href={`/admin/notifications/?org=${id}`}>open in Notifications</Link>.</p>}
    </>
  );
}

/** Profit & Loss for one customer: totals for the period and each shipment's charge, cost and profit. */
async function PnlTab({ orgId, sp }: { orgId: string; sp: Record<string, string | undefined> }) {
  const r = pnlRange(sp);
  const [{ total }, { rows: ships }] = await Promise.all([pnlByOrg(r.range, orgId), pnlShipments(r.range, orgId, 100)]);
  return (
    <>
      <nav className="pills mb12">{pnlPresets().map((p) => <Link key={p.label} className={p.qs === r.qs ? "pill on" : "pill"} href={`/admin/customers/${orgId}/?tab=pnl${p.qs ? `&${p.qs}` : ""}`}>{p.label}</Link>)}</nav>
      <PnlSummary r={total} scope={r.label} />
      <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>Per shipment (latest 100) · incl. GST · GST payable = collected − paid</h2>
        {ships.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No booked shipments in this period.</p> : <PnlShipmentTable rows={ships} />}
      </section>
      <p className="tiny muted mt8">Charged and costs incl. GST. Charged = freight (FOD rows include the freight the courier collects from the receiver) + weight discrepancy and RTO charged + WhatsApp messages and AI calls used. Costs = what the courier billed (courier bill’s AWB lines, else the confirmed or quoted charge) + the courier’s weight-discrepancy charge + RTO + WhatsApp / AI-calling provider cost. GST payable = GST collected − GST paid to couriers and providers. Profit = charged − costs − GST payable. Wallet balance is the customer’s money, not profit.</p>
    </>
  );
}

type Org = typeof schema.orgs.$inferSelect;
type User = typeof schema.users.$inferSelect;

const mailBack = (id: string, r: { ok: boolean; message: string }) => `/admin/customers/${id}/?${new URLSearchParams(r.ok ? { mailmsg: r.message } : { mailerr: r.message }).toString()}#send-email`;
async function mailInput(id: string, fd: FormData) {
  const [o] = await (await getDb()).select({ name: schema.orgs.name, businessName: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, id));
  return { name: String(fd.get("name") ?? "").trim() || o?.name || "", business: o?.businessName || o?.name || "", email: String(fd.get("email") ?? ""), bcc: String(fd.get("bcc") ?? "") };
}

/** A personal popup message for this customer's portal, and whether it was read. */
async function PopupCard({ orgId, action }: { orgId: string; action: (fd: FormData) => Promise<void> }) {
  const p = await customerPopup(orgId);
  const at = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return (
    <section className="card mt16" style={{ padding: 18 }} id="popup"><h2 style={{ fontSize: 15, margin: "0 0 10px" }}>Popup message to this customer</h2>
      {p && <div className="note small" style={{ marginBottom: 12 }}>
        <b>{p.title}</b> · sent {at(p.sentAt)} · {p.seenAt ? <b className="t-credit">Read {at(p.seenAt)}</b> : <b>Not read yet</b>}
        <span style={{ display: "block", whiteSpace: "pre-line", margin: "6px 0" }}>{p.body}</span>
        <form action={action}><button className="btn btn-sm btn-outline" name="remove" value="1">Remove popup</button></form>
      </div>}
      <form action={action} className="col" style={{ gap: 10 }}>
        <div className="field"><label htmlFor="pop-t">Heading</label><input id="pop-t" name="title" className="input" required minLength={3} maxLength={POPUP_MAX.title} /></div>
        <div className="field"><label htmlFor="pop-b">Message</label><textarea id="pop-b" name="body" className="input" rows={6} required minLength={5} maxLength={POPUP_MAX.body} /></div>
        <div className="row wrap" style={{ gap: 10, alignItems: "center" }}><button className="btn btn-sm btn-navy">Send popup</button><span className="tiny muted">Only this customer sees it, on the next page they open, until they close it. A new popup takes the place of the old one.</span></div>
      </form>
    </section>
  );
}

type MailActions = { kyc: ((fd: FormData) => Promise<void>) | null; offer: ((fd: FormData) => Promise<void>) | null; msg?: string; err?: string; staffEmail: string | null };

/** Customer → Send email: the KYC-approved email or the best-rates offer (rate calculator + PDF) in one click. */
function SendEmailCard({ org, users, mail }: { org: Org; users: User[]; mail: MailActions }) {
  const to = users.find((u) => u.active && u.email) ?? users.find((u) => u.email);
  return (
    <section className="card cu-card cu-wide" id="send-email"><h2>Send email</h2>
      <form className="col" style={{ gap: 10 }}>
        <div className="row wrap" style={{ gap: 10, alignItems: "end" }}>
          <div className="field" style={{ flex: "1 1 180px" }}><label htmlFor="se-name">Name</label><input id="se-name" name="name" className="input" defaultValue={to?.name ?? org.name} maxLength={80} required minLength={2} /></div>
          <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="se-email">Email</label><input id="se-email" name="email" type="email" className="input" defaultValue={to?.email ?? ""} required placeholder="name@example.com" /></div>
          <div className="field" style={{ flex: "1 1 220px" }}><label htmlFor="se-bcc">Hidden copy to (optional)</label><input id="se-bcc" name="bcc" type="email" className="input" defaultValue={mail.staffEmail ?? ""} /></div>
          {mail.offer && <div className="field" style={{ width: 110 }}><label htmlFor="se-m">Offer margin (%)</label><input id="se-m" name="margin" type="number" step="0.01" min="0" max="100" className="input" defaultValue="" placeholder="Defaults" title="Blank = each provider's default margin (Admin → Pricing)" /></div>}
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          {mail.kyc && <button className="btn btn-sm btn-navy" formAction={mail.kyc}>Send &ldquo;KYC Approved&rdquo; email</button>}
          {mail.offer && <button className="btn btn-sm btn-orange" formAction={mail.offer}>Send Best-Rates Offer email</button>}
        </div>
        <p className="tiny muted" style={{ margin: 0 }}>
          <b>KYC Approved</b>: &ldquo;your KYC is approved and your rates are customised for our best prices&rdquo;, with Start Shipping and See Your Rates buttons.{" "}
          <b>Best-Rates Offer</b>: a special-offer email with their own rate calculator link (our rates + the margin above, 10% by default) and the rate list PDF attached.
          Both are in English, from the Vishwaship sender email.
        </p>
        {mail.msg && <p className="small t-credit" style={{ margin: 0 }} role="status">✓ {mail.msg}</p>}
        {mail.err && <p className="small err" style={{ margin: 0 }} role="alert">{mail.err}</p>}
      </form>
    </section>
  );
}

async function Overview({ org, addr, users, showFull, markup, mail }: { org: Org; addr: { line1?: string; line2?: string; city?: string; state?: string; pincode?: string }; users: User[]; showFull: boolean; markup: string; mail: MailActions }) {
  const db = await getDb();
  const warehouses = await db.select().from(schema.warehouses).where(eq(schema.warehouses.orgId, org.id));
  const place = (a: { line1?: string | null; line2?: string | null; city?: string | null; state?: string | null; pincode?: string | null }) => (showFull ? [a.line1, a.line2, a.city, a.state, a.pincode] : [a.city, a.state, a.pincode]).filter(Boolean).join(", ") || "—";
  return (
    <div className="cu-grid">
      <section className="card cu-card"><h2>Business</h2>
        <dl className="kv-list">
          <dt>Company</dt><dd>{org.businessName}</dd>
          <dt>GSTIN</dt><dd className="mono">{org.gstin ?? "—"}</dd>
          <dt>Address</dt><dd>{place(addr)}{!showFull && <span className="tiny muted"> (full address: KYC-document access)</span>}</dd>
          <dt>Monthly volume</dt><dd>{org.expectedMonthlyVolume ?? "—"}</dd>
          <dt>Joined</dt><dd>{day(org.createdAt)}</dd>
          <dt>Markup</dt><dd>{markup}</dd>
        </dl>
      </section>
      <section className="card cu-card"><h2>Contacts</h2>
        {users.length === 0 ? <p className="small muted">No login users.</p> : <ul className="plain-list">{users.map((u) => (
          <li key={u.id} className="small" style={{ padding: "4px 0" }}><b>{u.name}</b>{!u.active && <span className="chip c-cancelled" style={{ marginLeft: 6 }}>inactive</span>}
            <div className="tiny muted">{u.email ?? "no email"}{u.emailVerifiedAt ? " ✓" : ""} · {u.mobile ?? "no mobile"}{u.googleSub ? " · Google sign-in" : ""}</div></li>
        ))}</ul>}
      </section>
      {(mail.kyc || mail.offer) && <SendEmailCard org={org} users={users} mail={mail} />}
      <section className="card cu-card cu-wide"><h2>Pickup addresses ({warehouses.length})</h2>
        {warehouses.length === 0 ? <p className="small muted">No pickup addresses yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Name</th><th>Address</th><th>Contact</th><th>Mobile check</th></tr></thead>
            <tbody>{warehouses.map((w) => <tr key={w.id}><td className="small b">{w.label}<div className="tiny muted mono">{w.code}</div></td><td className="small">{place(w)}</td><td className="small">{w.contactName}{showFull ? ` · ${w.mobile}` : ""}</td><td><span className={`chip ${w.mobileVerifiedAt ? "c-active" : "c-pending"}`}>{w.mobileVerifiedAt ? "Verified" : "Not verified"}</span></td></tr>)}</tbody></table></div>
        )}
      </section>
    </div>
  );
}

async function ShipmentsTab({ orgId }: { orgId: string }) {
  const f = parseOrderFilters({ ...ALL_TIME, customer: orgId, size: "25" });
  const list = await adminOrderRows(f);
  return (
    <>
      <p className="small mb8">Latest {list.rows.length} of {list.total.toLocaleString("en-IN")} orders · <Link className="link-navy" href={`/admin/shipments/?customer=${orgId}&from=2020-01-01`}>Open in All Shipments (filters, tabs, all pages) →</Link></p>
      <div className="card p0 tbl-wrap"><table className="tbl">
        <thead><tr><th>Order ID</th><th>AWB / LR</th><th>Booking date</th><th>Courier</th><th>Type</th><th>Status</th></tr></thead>
        <tbody>
          {list.rows.length === 0 && <tr><td colSpan={6} className="center small muted">No orders yet.</td></tr>}
          {list.rows.map((r) => { const st = orderStatusText(r); const x = r.shipment; return (
            <tr key={r.id}>
              <td>{x ? <Link className="b link-navy" href={`/admin/shipments/${x.id}/`}>{r.orderNumber}</Link> : <span className="b">{r.orderNumber}</span>}</td>
              <td className="mono small">{x?.awb ? <Link className="id-link" href={`/admin/shipments/${x.id}/#tracking`}>{x.awb}</Link> : "—"}</td>
              <td className="small nowrap">{x ? day(x.bookedAt) : `Not booked · ${day(r.createdAt)}`}</td>
              <td className="small">{x?.carrierName ?? "—"}</td>
              <td className="small">{r.type}</td>
              <td><span className={`chip ${TONE_CHIP[st.tone] ?? "c-pending"}`}>{st.text}</span></td>
            </tr>
          ); })}
        </tbody>
      </table></div>
    </>
  );
}

async function WalletTab({ orgId, sp, balance }: { orgId: string; sp: { from?: string; to?: string; type?: string; q?: string; page?: string }; balance: { availablePaise: number; postedPaise: number; reservedPaise: number } }) {
  const d = (v: string | undefined, fb: Date) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fb.toISOString().slice(0, 10));
  const fromS = d(sp.from, new Date(Date.now() - 180 * 86400_000)), toS = d(sp.to, new Date(Date.now() + 5.5 * 3600_000));
  const type = (PASSBOOK_TYPES.find((t) => t.key === sp.type)?.key ?? "all") as PassbookType | "all";
  const items = await passbookHistory(orgId, { from: new Date(`${fromS}T00:00:00+05:30`), to: new Date(`${toS}T23:59:59.999+05:30`), type, q: sp.q });
  return (
    <>
      <form className="card mb12 pb-filter">
        <input type="hidden" name="tab" value="wallet" />
        <div className="field"><label htmlFor="wf">From</label><input id="wf" type="date" name="from" className="input" defaultValue={fromS} /></div>
        <div className="field"><label htmlFor="wt">To</label><input id="wt" type="date" name="to" className="input" defaultValue={toS} /></div>
        <div className="field"><label htmlFor="wq">Order ID or AWB</label><input id="wq" type="search" name="q" className="input" defaultValue={sp.q ?? ""} placeholder="Search by order id or AWB" maxLength={60} /></div>
        <div className="field"><label htmlFor="wty">Transaction type</label><select id="wty" name="type" className="select" defaultValue={type}>{PASSBOOK_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></div>
        <button className="btn btn-navy">Apply</button>
      </form>
      <PassbookView items={items} balance={balance} links={{ order: (_id, n) => `/admin/shipments/?customer=${orgId}&from=2020-01-01&q=${encodeURIComponent(n)}`, recharge: (rid) => `/admin/recharges/?id=${rid}` }}
        pager={{ page: Number(sp.page) || 1, href: (n) => `/admin/customers/${orgId}/?${new URLSearchParams(Object.entries({ tab: "wallet", from: sp.from, to: sp.to, type: sp.type, q: sp.q, page: String(n) }).filter(([, v]) => v) as [string, string][]).toString()}` }} />
    </>
  );
}

const DOC_LABEL: Record<string, string> = { aadhaar: "Aadhaar", pan: "PAN", cancelled_cheque: "Cancelled cheque", gst_certificate: "GST certificate" };
async function KycBilling({ orgId, org, showDocs, reasons, canApprove, canBill, approve, msg, err }: { orgId: string; org: Org; showDocs: boolean; reasons: string[]; canApprove: boolean; canBill: boolean; approve: (fd: FormData) => Promise<void>; msg?: string; err?: string }) {
  const db = await getDb();
  const docs = await db.select({ id: schema.kycDocuments.id, docType: schema.kycDocuments.docType, status: schema.kycDocuments.status, masked: schema.kycDocuments.maskedNumber, reason: schema.kycDocuments.reviewReason, at: schema.kycDocuments.createdAt, reviewedAt: schema.kycDocuments.reviewedAt, key: schema.kycDocuments.storageKey, mime: schema.kycDocuments.mime })
    .from(schema.kycDocuments).where(eq(schema.kycDocuments.orgId, orgId)).orderBy(desc(schema.kycDocuments.createdAt));
  const inv = (await orgSetting<{ businessName?: string; gstin?: string }>(orgId, "invoice_settings")) ?? {};
  const billing = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.orgId, orgId)).orderBy(desc(schema.billingDocuments.docDate)).limit(20);
  return (
    <div className="cu-grid">
      <section className="card cu-card"><h2>KYC</h2>
        <p className="small" style={{ margin: 0 }}>Status: <span className={`chip ${KYC_CHIP[org.kycStatus] ?? "c-pending"}`}>{KYC_LABEL[org.kycStatus] ?? org.kycStatus}</span></p>
        {reasons.length > 0 && <p className="small t-debit">Changes asked: {reasons.join(" · ")}</p>}
        {showDocs ? (
          docs.length === 0 ? <p className="small muted">No documents uploaded.</p> : <ul className="plain-list">{docs.map((x) => <li key={x.id} className="small" style={{ padding: "6px 0" }}><KycDocPreview src={signedLink(x.key, 900)} mime={x.mime} label={DOC_LABEL[x.docType] ?? x.docType} /><div className="row between" style={{ gap: 8, marginTop: 4 }}><span><b>{DOC_LABEL[x.docType] ?? x.docType}</b>{x.masked ? <span className="mono tiny muted"> {x.masked}</span> : null}<div className="tiny muted">Uploaded {day(x.at)}{x.reviewedAt ? ` · reviewed ${day(x.reviewedAt)}` : ""}{x.reason ? ` · ${x.reason}` : ""}</div></span><span className={`chip ${KYC_CHIP[x.status] ?? "c-pending"}`}>{x.status.replace(/_/g, " ")}</span></div></li>)}</ul>
        ) : <p className="small muted">{docs.length} document(s). Viewing KYC documents needs KYC-document access.</p>}
        <p className="small" style={{ margin: "8px 0 0" }}><Link className="link" href={`/admin/kyc/?org=${orgId}`}>Review or upload KYC documents →</Link></p>
        {msg && <p className="small t-credit mt8" role="status">✓ {msg}</p>}
        {err && <p className="small err mt8" role="alert">{err}</p>}
        {canApprove && org.kycStatus !== "approved" && (
          <form action={approve} className="col mt12" style={{ gap: 8, borderTop: "1px solid #e9eef5", paddingTop: 12 }}>
            <b className="small">Approve KYC manually</b>
            <p className="tiny muted" style={{ margin: 0 }}>Approves this customer&apos;s KYC without documents. Their KYC rates start at once and they get the &ldquo;KYC approved — your best rates are active&rdquo; email (and WhatsApp, if switched on).</p>
            <div className="field"><label htmlFor="kyc-note">Note (optional, only staff see it)</label><input id="kyc-note" name="note" className="input" maxLength={300} placeholder="e.g. Verified on call / known customer" /></div>
            <button className="btn btn-sm btn-orange" style={{ alignSelf: "start" }}>Approve KYC now</button>
          </form>
        )}
      </section>
      <section className="card cu-card"><h2>GST billing details</h2>
        <p className="small" style={{ margin: "0 0 8px" }}>Printed as <b>Bill to</b> on Vishwaship tax invoices, credit and debit notes. The GSTIN decides the place of supply (CGST + SGST in our state, IGST otherwise).</p>
        <dl className="kv-list">
          <dt>Bill to</dt><dd>{org.gstLegalName || org.businessName}</dd>
          <dt>GSTIN</dt><dd className="mono">{org.gstin ?? "Unregistered"}{org.gstin ? <span className="tiny muted"> · {stateName(gstinState(org.gstin))}</span> : null}</dd>
          <dt>Billing address</dt><dd>{formatAddress((org.address ?? {}) as { line1?: string; line2?: string; city?: string; state?: string; pincode?: string }) || "—"}</dd>
          {(inv.businessName || inv.gstin) && <><dt>Own invoices to buyers</dt><dd>{inv.businessName || org.businessName}{inv.gstin ? <span className="mono"> · {inv.gstin}</span> : null}</dd></>}
        </dl>
        {canBill && (() => { const ad = (org.address ?? {}) as { line1?: string; line2?: string; city?: string; state?: string; pincode?: string }; return (
          <details className="mt8"><summary className="small b" style={{ cursor: "pointer" }}>Edit GST billing details</summary>
            <AdminOpForm op="customer_gst" submit="Save GST details" extra={{ orgId }} fields={[
              { name: "gstLegalName", label: "Legal name (as on GST certificate)", value: org.gstLegalName ?? "", placeholder: org.businessName, wide: true },
              { name: "gstin", label: "GSTIN (blank = unregistered)", value: org.gstin ?? "" },
              { name: "line1", label: "Billing address line 1", value: ad.line1 ?? "", wide: true }, { name: "line2", label: "Line 2", value: ad.line2 ?? "", wide: true },
              { name: "city", label: "City", value: ad.city ?? "" }, { name: "state", label: "State", value: ad.state ?? "" }, { name: "pincode", label: "PIN code", value: ad.pincode ?? "" },
            ]} />
            <p className="tiny muted mt8">Applies to invoices and notes issued from now on. Issued documents keep the details they were issued with.</p>
          </details>
        ); })()}
      </section>
      <section className="card cu-card cu-wide"><h2>Invoices &amp; notes</h2>
        {billing.length === 0 ? <p className="small muted">No invoices, credit or debit notes yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Number</th><th>Type</th><th className="r">Total</th></tr></thead>
            <tbody>{billing.map((b) => <tr key={b.id}><td className="small">{day(b.docDate)}</td><td className="small mono b"><Link className="link" href={`/admin/billing-documents/${b.id}/`}>{b.number}</Link></td><td className="small">{b.kind.replace(/_/g, " ")}</td><td className="r small b">{formatINR(b.totalPaise)}</td></tr>)}</tbody></table></div>
        )}
        <p className="small" style={{ margin: "8px 0 0" }}><Link className="link" href="/admin/billing-documents/">All invoices &amp; notes →</Link></p>
      </section>
    </div>
  );
}

async function FeaturesTab({ orgId, write }: { orgId: string; write: boolean }) {
  const db = await getDb();
  const f = await resolveFeatures(orgId);
  const plans = await db.select().from(schema.plans).where(eq(schema.plans.active, true));
  const history = await db.select({ s: schema.orgSubscriptions, p: schema.plans }).from(schema.orgSubscriptions).innerJoin(schema.plans, eq(schema.plans.id, schema.orgSubscriptions.planId)).where(eq(schema.orgSubscriptions.orgId, orgId)).orderBy(desc(schema.orgSubscriptions.createdAt)).limit(10);
  const SRC: Record<string, string> = { customer: "Customer override", plan: "From plan", global: "Global setting", default: "Default" };
  return (
    <div className="split" style={{ gap: 16, alignItems: "start" }}>
      <section className="card p0">
        <h2 className="b small card-h" style={{ margin: 0 }}>Effective modules</h2>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Module</th><th>Status</th><th>Why</th>{write && <th>Override</th>}</tr></thead>
          <tbody>{MODULES.map((m) => {
            const e = f.modules[m.key];
            return (
              <tr key={m.key}>
                <td className="small">{m.label}</td>
                <td><span className={`chip ${e.enabled ? "c-active" : "c-draft"}`}>{e.enabled ? "On" : "Off"}</span></td>
                <td className="tiny muted">{SRC[e.source]}</td>
                {write && <td><FeatureButtons orgId={orgId} module={m.key} label={m.label} current={e.source === "customer" ? (e.enabled ? "on" : "off") : "inherit"} /></td>}
              </tr>
            );
          })}</tbody></table></div>
        <p className="tiny muted" style={{ padding: "0 16px 12px" }}>A customer override with WhatsApp notifications “On” also allows both WhatsApp events without a plan.</p>
      </section>
      <section className="card" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Subscription</h2>
        {f.plan ? <p className="small">Active plan: <b>{f.plan.name}</b>{f.subscription?.expiresAt ? ` · expires ${f.subscription.expiresAt.toLocaleDateString("en-IN")}` : " · no expiry"}</p> : <p className="small muted">No active plan.</p>}
        {write && <PlanControls orgId={orgId} currentPlanId={f.plan?.id ?? null} plans={plans.map((p) => ({ id: p.id, label: `${p.name} · ${formatINR(p.pricePaise)}/${p.billingPeriodDays}d` }))} />}
        {write && plans.length === 0 && <p className="tiny muted mt8">Create a plan first in <Link className="link" href="/admin/plans/">Plans &amp; Features</Link>.</p>}
        {history.length > 0 && <ul className="plain-list mt12">{history.map(({ s: h, p }) => <li key={h.id} className="small row between"><span>{p.name} · {h.startsAt.toLocaleDateString("en-IN")}{h.expiresAt ? ` → ${h.expiresAt.toLocaleDateString("en-IN")}` : ""}</span><span className={`chip ${h.status === "active" ? "c-active" : "c-draft"}`}>{h.status}</span></li>)}</ul>}
      </section>
    </div>
  );
}

async function NegativeWalletStrip({ orgId, postedPaise, write }: { orgId: string; postedPaise: number; write: boolean }) {
  const { heldOrders, walletDue } = await import("@/server/wallet-hold");
  const held = await heldOrders(orgId);
  const due = postedPaise < 0 ? await walletDue(orgId) : null;
  if (postedPaise >= 0 && !held.length) return null;
  const f = await resolveFeatures(orgId);
  const credit = f.modules.negative_wallet_credit;
  return (
    <section className={`card mb12 ${credit.enabled ? "bl-orange" : "bl-red"}`} style={{ padding: "10px 14px" }} aria-label="Negative wallet">
      <div className="row wrap between" style={{ gap: 10 }}>
        <span className="small">
          <b>{postedPaise < 0 ? `Wallet negative: −${formatINR(-postedPaise)}.` : `Wallet ${formatINR(postedPaise)} — held orders can be booked again.`}</b>{" "}
          {postedPaise >= 0 ? "" : credit.enabled ? "Credit is ON: this account may keep booking while negative." : "New bookings are on hold and shipments not picked up yet are cancelled automatically, only as many as the dues need, until the customer recharges to ₹0 or more; the rest is recovered from COD payouts."}
          {" "}{held.length ? <>Held orders: {held.map((h, i) => <span key={h.id}>{i ? ", " : ""}<span className="mono">{h.orderNumber}</span>{h.totalPaise ? ` (${formatINR(h.totalPaise)})` : ""}{h.cancelled ? ` · auto-cancelled${h.cancelledAwb ? ` AWB ${h.cancelledAwb}` : ""}` : ""}</span>)}.</> : "No order held yet."}
          {due && !credit.enabled && due.moving.length > 0 && <span style={{ display: "block", marginTop: 4 }}><b>On the way ({due.moving.length}):</b> {due.moving.map((m) => `${m.awb ?? m.orderNumber} (${m.courier})`).join(", ")}. {due.noticeAt ? `Time to recharge ${due.over ? "ended" : "ends"} ${new Date(due.deadline).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}.` : "The customer is told within 5 minutes."} To hold a parcel, ask the courier: the software does not stop it.</span>}
        </span>
        {write && <span className="row tiny" style={{ gap: 6 }}>Allow booking on credit: <FeatureButtons orgId={orgId} module="negative_wallet_credit" label="Booking on credit" current={credit.source === "customer" ? (credit.enabled ? "on" : "off") : "inherit"} /></span>}
      </div>
    </section>
  );
}
