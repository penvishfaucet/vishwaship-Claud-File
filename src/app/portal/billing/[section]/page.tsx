import { HelpTip } from "@/components/portal/daily/HelpTip";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { Banknote, Bell, BookOpen, Download, FileMinus, FilePlus, FileText, Library, Printer, Truck, Wallet } from "lucide-react";
import { BuyCredits } from "@/components/portal/BuyCredits";
import { RechargeV2 } from "@/components/portal/RechargeV2";
import { getPaymentSettings, usableGateways } from "@/server/payments/settings";
import { METHOD_LABEL, rechargeStatus } from "@/lib/recharge";
import { formatINR } from "@/lib/money";
import { codOverview, creditHistory, documentsOf, ledgerStatement, range, rechargesOf, shippingCharges } from "@/server/billing";
import { t } from "@/server/content";
import { getDb, schema } from "@/server/db/client";
import { PassbookView } from "@/components/billing/PassbookView";
import { PASSBOOK_TYPES, type PassbookType, passbookHistory } from "@/server/passbook";
import { portalContext } from "@/server/portal/context";
import { creditPrice } from "@/server/notifications/credits";
import { codSettings } from "@/server/whatsapp/service";
import { getSetting } from "@/server/quotes/service";

const SECTIONS = {
  passbook: { title: "Passbook", desc: "Every wallet credit and debit with its reference and running balance.", export: "passbook" },
  "cod-remittance": { title: "COD Remittance", desc: "Cash collected from your buyers, remittance batches, deductions and payout references.", export: "cod" },
  "shipping-charges": { title: "Shipping Charges", desc: "Charge breakdown per AWB / LR: freight, COD fee, surcharges, GST and weight adjustments.", export: "charges" },
  recharges: { title: "All Recharges", desc: "Wallet recharges, payment references, payment status and wallet credit status.", export: "recharges" },
  invoices: { title: "Invoices", desc: "Vishwaship tax invoices for your shipping charges.", export: "invoices" },
  "credit-notes": { title: "Credit Notes", desc: "Amounts credited back to you — waived weight charges, refunds and corrections.", export: "credit_notes" },
  "debit-notes": { title: "Debit Notes", desc: "Additional charges raised after booking, such as weight discrepancies.", export: "debit_notes" },
  ledgers: { title: "Ledgers", desc: "Account statement for any period: opening balance, entries and closing balance.", export: "ledger" },
  "notification-credits": { title: "Notification Credit History", desc: "Notification credit purchases, usage per message, refunds and balance.", export: "credits" },
} as const;
type Section = keyof typeof SECTIONS;
/** Billing tab bar (owner 2026-12-02: one row of tabs like the courier panel, instead of a page header). */
const TAB_ICON: Record<Section, typeof Wallet> = { passbook: BookOpen, "cod-remittance": Banknote, "shipping-charges": Truck, recharges: Wallet, invoices: FileText, "credit-notes": FilePlus, "debit-notes": FileMinus, ledgers: Library, "notification-credits": Bell };

const d = (x: Date | null | undefined) => (x ? x.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—");
const dt = (x: Date) => x.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const amt = (p: number | null | undefined) => (p == null ? "—" : formatINR(p));
const R = { textAlign: "right" as const };
type SP = { page?: string; period?: string; from?: string; to?: string; recharge?: string; q?: string; type?: string; amount?: string; next?: string; stage?: string };
/** Continue links after a recharge: only our own pages. */
const NEXT: Record<string, string> = { deposit: "/portal/store/managed-ads/", plan: "/portal/plan/" };

export default async function BillingSection({ params, searchParams }: { params: Promise<{ section: string }>; searchParams: Promise<SP> }) {
  const { section } = await params;
  if (!(section in SECTIONS)) notFound();
  const key = section as Section;
  const sp = await searchParams;
  const ctx = await portalContext();
  const db = await getDb();
  const showRecharge = ["passbook", "recharges"].includes(key);
  const pay = showRecharge ? await getPaymentSettings() : null;
  const gws = showRecharge ? await usableGateways() : [];
  // Plans: after the Gold / Silver trial shipments every recharge must be at least that plan's minimum
  const planMin = showRecharge ? await (await import("@/server/plans")).accountMinRecharge(ctx.org.id) : null;
  const planMinPaise = planMin?.minPaise ?? 0;
  // First 2 recharges: any amount online; after that ₹500 (or the plan minimum) — one rule for web and app
  const lim = showRecharge && pay ? await (await import("@/server/payments/limits")).rechargeLimits(ctx.org.id, pay) : null;
  const startPaise = lim?.freeLeft ? 0 : lim?.online.minPaise ?? 0;
  const meta = SECTIONS[key];
  const dated = ["passbook", "shipping-charges", "ledgers"].includes(key);
  const { from, to } = range(sp, key === "ledgers" ? 30 : 90);
  const qs = new URLSearchParams(Object.entries({ from: sp.from, to: sp.to }).filter(([, v]) => v) as [string, string][]).toString();
  const pbType = (PASSBOOK_TYPES.find((t) => t.key === sp.type)?.key ?? "all") as PassbookType | "all";
  return (
    <>
      <HelpTip screen="billing" />
      <nav className="bill-tabs" aria-label={await t("nav.billing")}>
        {(Object.keys(SECTIONS) as Section[]).map((k) => { const I = TAB_ICON[k]; return <Link key={k} href={`/portal/billing/${k}/`} className={k === key ? "on" : ""} aria-current={k === key ? "page" : undefined}><I size={16} aria-hidden /> {SECTIONS[k].title}</Link>; })}
      </nav>
      <div className="bill-sub">
        <p className="small muted" style={{ margin: 0 }}>{meta.desc}</p>
        <div className="actions">
          {key === "passbook" && <span className="bill-bal"><Wallet size={14} /> Balance <b>{formatINR(ctx.walletAvailable)}</b>{ctx.walletReserved ? <span className="tiny muted"> · on hold {formatINR(ctx.walletReserved)}</span> : null}</span>}
          <a className="btn btn-sm btn-outline" href={`/api/portal/export/${meta.export}?${qs}`}><Download size={15} /> CSV</a>
          <a className="btn btn-sm btn-outline" href={`/api/portal/export/${meta.export}?${qs}${qs ? "&" : ""}format=xlsx`}><Download size={15} /> Excel</a>
        </div>
      </div>
      {showRecharge && pay && (
        <details className="card mb16 bill-recharge" open={key === "recharges" || !!sp.recharge || !!sp.amount}>
          <summary><Wallet size={16} aria-hidden /> Recharge wallet <span className="small muted">· available {formatINR(ctx.walletAvailable)}</span></summary>
          <div style={{ padding: "0 14px 14px" }}>
          <div className="stat bl-orange mb12">
            <div className="t"><Wallet size={14} /> Available balance</div>
            <div className="v">{formatINR(ctx.walletAvailable)}</div>
            <div className="s">Posted {formatINR(ctx.walletPosted)}{ctx.walletReserved ? ` · on hold ${formatINR(ctx.walletReserved)}` : ""}</div>
          </div>
          {lim?.note && <p className="note small mb12" role="note">{lim.note}</p>}
          <RechargeV2
            balancePaise={ctx.walletAvailable}
            gateways={gws.map((g) => g.gateway)}
            demo={!gws.length && process.env.NODE_ENV !== "production"}
            online={lim!.online}
            manual={pay.manual.enabled && pay.manual.upiId && pay.manual.qrKey ? { upiId: pay.manual.upiId, payeeName: pay.manual.payeeName, hasQr: !!pay.manual.qrKey, instructions: pay.manual.instructions, discountBps: pay.manual.discountBps, minPaise: Math.max(pay.manual.minPaise, planMinPaise), maxPaise: pay.manual.maxPaise, reviewMessage: pay.manual.reviewMessage } : null}
            autoFocus={!!sp.recharge || !!sp.amount}
            initialAmount={/^\d{1,7}$/.test(sp.amount ?? "") && Number(sp.amount) * 100 >= startPaise ? sp.amount : planMinPaise > 0 && startPaise > 0 ? String(startPaise / 100) : undefined}
            next={sp.next && NEXT[sp.next] ? { href: NEXT[sp.next], label: sp.next === "plan" ? "Back to My Plan" : "Continue to pay the security deposit" } : undefined}
          />
          {await (async () => {
            // Plans: each plan's countdown and the recharge that activates it
            const pb = await (await import("@/server/plans")).planBook(ctx.org.id).catch(() => null);
            if (!pb?.offered) return null;
            const { PlanCountdown } = await import("@/components/portal/PlanCountdown");
            return (
              <p className="small mt12" style={{ margin: "12px 0 0" }}>
                Plans: <PlanCountdown book={pb} />
                {" · "}<Link className="link-navy" href="/portal/plan/">See plans →</Link>
              </p>
            );
          })()}
          </div>
        </details>
      )}
      {dated && (
        <form className="card mb12 pb-filter">
          <div className="field"><label htmlFor="bf">From</label><input id="bf" type="date" name="from" className="input" defaultValue={sp.from ?? from.toISOString().slice(0, 10)} /></div>
          <div className="field"><label htmlFor="bt">To</label><input id="bt" type="date" name="to" className="input" defaultValue={sp.to ?? to.toISOString().slice(0, 10)} /></div>
          {key === "passbook" && <div className="field"><label htmlFor="bq">Order ID or AWB</label><input id="bq" type="search" name="q" className="input" defaultValue={sp.q ?? ""} placeholder="Search by order id or AWB" maxLength={60} /></div>}
          {key === "passbook" && <div className="field"><label htmlFor="btype">Transaction type</label><select id="btype" name="type" className="select" defaultValue={pbType}>{PASSBOOK_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></div>}
          <button className="btn btn-navy">Apply</button>
          <Link className="btn btn-outline" href={`/portal/billing/${key}/`}>Reset</Link>
        </form>
      )}
      {key === "passbook" && <PassbookView items={await passbookHistory(ctx.org.id, { from, to, type: pbType, q: sp.q })} links={{ order: (id) => `/portal/orders/${id}/`, recharge: (id) => `/portal/billing/recharges/${id}/` }}
        pager={{ page: Number(sp.page) || 1, href: (n) => `/portal/billing/passbook/?${new URLSearchParams(Object.entries({ from: sp.from, to: sp.to, type: sp.type, q: sp.q, page: String(n) }).filter(([, v]) => v) as [string, string][]).toString()}` }} />}
      {key === "ledgers" && <Ledger orgId={ctx.org.id} from={from} to={to} />}
      {key === "shipping-charges" && <Charges orgId={ctx.org.id} from={from} to={to} />}
      {key === "cod-remittance" && <Cod orgId={ctx.org.id} sp={sp} />}
      {key === "recharges" && <Recharges orgId={ctx.org.id} />}
      {key === "invoices" && <Docs orgId={ctx.org.id} kind="invoice" />}
      {key === "credit-notes" && <Docs orgId={ctx.org.id} kind="credit_note" />}
      {key === "debit-notes" && <Docs orgId={ctx.org.id} kind="debit_note" />}
      {key === "notification-credits" && <Credits orgId={ctx.org.id} balance={ctx.credits} wallet={ctx.walletAvailable} />}
    </>
  );
}

const Empty = ({ text }: { text: string }) => <div className="card empty"><p className="muted">{text}</p></div>;

async function Ledger({ orgId, from, to }: { orgId: string; from: Date; to: Date }) {
  const st = await ledgerStatement(orgId, from, to);
  const posted = st.entries.filter((e) => e.amountPaise !== 0);
  return (
    <>
      <div className="stats mb12">
        <div className="stat bl-blue"><div className="t">Opening balance</div><div className="v">{formatINR(st.opening)}</div><div className="s">{d(from)}</div></div>
        <div className="stat bl-green"><div className="t">Credits</div><div className="v">{formatINR(st.credits)}</div></div>
        <div className="stat bl-red"><div className="t">Debits</div><div className="v">{formatINR(st.debits)}</div></div>
        <div className="stat bl-orange"><div className="t">Closing balance</div><div className="v">{formatINR(st.closing)}</div><div className="s">{d(to)}</div></div>
      </div>
      {posted.length === 0 ? <Empty text="No posted entries in this period. Holds for pending bookings are not ledger entries." /> : (
        <div className="card p0 tbl-wrap"><table className="tbl">
          <thead><tr><th>Date</th><th>Particulars</th><th>Reference</th><th style={R}>Debit</th><th style={R}>Credit</th><th style={R}>Balance</th></tr></thead>
          <tbody>
            <tr><td className="small">{d(from)}</td><td className="small b">Opening balance</td><td /><td /><td /><td style={R} className="small b">{formatINR(st.opening)}</td></tr>
            {posted.map((e) => <tr key={e.id}><td className="small">{dt(e.createdAt)}</td><td className="small">{e.memo ?? e.kind.replace(/_/g, " ")}</td><td className="tiny mono muted">{e.refId ?? "—"}</td><td style={R} className="small">{e.amountPaise < 0 ? formatINR(-e.amountPaise) : ""}</td><td style={R} className="small">{e.amountPaise > 0 ? formatINR(e.amountPaise) : ""}</td><td style={R} className="small">{formatINR(e.balanceAfterPaise)}</td></tr>)}
            <tr><td className="small">{d(to)}</td><td className="small b">Closing balance</td><td /><td style={R} className="small b">{formatINR(st.debits)}</td><td style={R} className="small b">{formatINR(st.credits)}</td><td style={R} className="small b">{formatINR(st.closing)}</td></tr>
          </tbody>
        </table></div>
      )}
    </>
  );
}

async function Charges({ orgId, from, to }: { orgId: string; from: Date; to: Date }) {
  const rows = await shippingCharges(orgId, from, to);
  if (!rows.length) return <Empty text="No shipments booked in this period." />;
  const sum = (k: "freight" | "codFee" | "surcharges" | "gst" | "weightAdjustment" | "total") => rows.reduce((t, r) => t + (r[k] ?? 0), 0);
  return (
    <div className="card p0 tbl-wrap">
      <table className="tbl">
        <thead><tr><th>Date</th><th>Order</th><th>AWB / LR</th><th>Courier</th><th>Chargeable</th><th style={R}>Freight</th><th style={R}>COD fee</th><th style={R}>Surcharges</th><th style={R}>GST</th><th style={R}>Weight adj.</th><th style={R}>Total</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="small">{d(r.createdAt)}</td><td><Link className="link-navy small" href={`/portal/orders/${r.orderId}/`}>{r.orderNumber}</Link></td>
              <td className="mono tiny">{r.awb ?? r.lr ?? "—"}</td><td className="small">{r.carrier}</td><td className="small">{(r.chargeableGrams / 1000).toFixed(2)} kg</td>
              <td style={R} className="small" title={r.lines.map((l) => `${l.label}: ${formatINR(l.sell)}`).join("\n")}>{amt(r.freight)}</td>
              <td style={R} className="small">{amt(r.codFee)}</td><td style={R} className="small">{amt(r.surcharges)}</td><td style={R} className="small">{amt(r.gst)}</td>
              <td style={R} className={r.weightAdjustment ? "small t-debit" : "small muted"}>{r.weightAdjustment ? formatINR(r.weightAdjustment) : "—"}</td>
              <td style={R} className="small b">{formatINR(r.total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={5} className="b">Total ({rows.length})</td><td style={R} className="b">{formatINR(sum("freight"))}</td><td style={R} className="b">{formatINR(sum("codFee"))}</td><td style={R} className="b">{formatINR(sum("surcharges"))}</td><td style={R} className="b">{formatINR(sum("gst"))}</td><td style={R} className="b">{formatINR(sum("weightAdjustment"))}</td><td style={R} className="b">{formatINR(sum("total"))}</td></tr></tfoot>
      </table>
      <p className="tiny muted" style={{ padding: "8px 12px", margin: 0 }}>Amounts are what you were charged (selling price). Hover a freight value to see every component.</p>
    </div>
  );
}

/** Owner 2026-12-02: what is in transit, what is delivered and not paid yet, the next remittance (date + amount), what is paid — each with an Excel of its orders. */
async function CodTiles({ orgId, stage, range }: { orgId: string; stage?: string; range: import("@/lib/cod-period").CodRange | null }) {
  const { codSummary, pickLines } = await import("@/server/cod/center");
  const { codRangeQuery } = await import("@/lib/cod-period");
  const { CodPeriodBar } = await import("@/components/billing/CodPeriodBar");
  const rq = codRangeQuery(range);
  const { CodStageList } = await import("@/components/billing/CodStageList");
  const { Download: Dl } = await import("lucide-react");
  const sm = await codSummary({ orgId, range });
  const dl = (which: string) => `/api/portal/cod/export?which=${which}${rq}`;
  const nextLabel = sm.next ? new Date(`${sm.next.day}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }) : null;
  const steps: Array<{ n: string; key: string; title: string; paise: number; orders: number; note: string; state: string; href: string }> = [
    { n: "1", key: "in_transit", title: "In transit", paise: sm.inTransit.paise, orders: sm.inTransit.orders, note: "on the way — COD not collected yet", state: sm.inTransit.orders ? "ok" : "idle", href: dl("in_transit") },
    { n: "2", key: "awaiting_courier", title: "Delivered", paise: sm.awaitingCourier.paise, orders: sm.awaitingCourier.orders, note: "COD collected — waiting for the courier to pay", state: sm.awaitingCourier.orders ? "ok" : "idle", href: dl("awaiting_courier") },
    { n: "3", key: "next", title: nextLabel ? `Next remittance · ${nextLabel}` : "Next remittance", paise: sm.next?.netPaise ?? 0, orders: sm.next?.orders ?? 0, note: sm.next ? "courier has paid — coming to your bank (after any deductions)" : "paid every Wednesday & Saturday once the courier pays", state: sm.next ? "warn" : "idle", href: dl("next") },
    { n: "4", key: "paid", title: "Paid to your bank", paise: sm.paid.paise, orders: sm.paid.payouts, note: "payouts — a statement is emailed with each", state: sm.paid.payouts ? "ok" : "idle", href: dl("paid") },
  ];
  return (
    <>
      <CodPeriodBar action="/portal/billing/cod-remittance/" range={range} excel={dl("all")} />
      <ol className="cj cj-4 mb12" aria-label="Your COD, step by step">
        {steps.map((st) => (
          <li key={st.n} className={`cj-step cj-${st.state}${stage === st.key ? " cj-on" : ""}`}>
            <Link className="cj-link" href={stage === st.key ? `/portal/billing/cod-remittance/?${rq.slice(1)}` : `/portal/billing/cod-remittance/?stage=${st.key}${rq}#cod-list`} aria-label={`${st.title}: see the orders`} aria-current={stage === st.key ? "true" : undefined}>
              <span className="cj-n">{st.n}</span><b className="cj-t">{st.title}</b><span className="cj-v">{formatINR(st.paise)}</span>
              <span className="cj-o">{st.orders} {st.n === "4" ? "payout" : "order"}{st.orders === 1 ? "" : "s"}</span><small className="cj-note">{st.note}</small>
              <span className="cj-view">{stage === st.key ? "Hide orders ▴" : "View orders ▾"}</span>
            </Link>
            <a className="cr-dl" href={st.href}><Dl size={12} /> Excel</a>
          </li>
        ))}
      </ol>
      <p className="small muted mb12">Total COD still to come: <b>{formatINR(sm.inTransit.paise + sm.delivered.paise)}</b> ({sm.inTransit.orders + sm.delivered.orders} orders) · <Link className="link-navy" href={`/portal/billing/cod-remittance/?stage=all${rq}#cod-list`}>View all COD orders</Link> · <a className="link-navy" href={dl("all")}>Excel</a></p>
      {stage && ["in_transit", "awaiting_courier", "next", "paid", "all"].includes(stage) && (
        <CodStageList lines={pickLines(sm.lines, stage, sm.next?.day ?? null)} title={stage === "all" ? "All COD orders" : steps.find((x) => x.key === stage)?.title ?? "COD orders"} excel={dl(stage)} closeHref={`/portal/billing/cod-remittance/?${rq.slice(1)}`} orderHref={(l) => `/portal/orders/${l.orderId}/`} />
      )}
    </>
  );
}

async function Cod({ orgId, sp }: { orgId: string; sp: SP }) {
  const c = await codOverview(orgId);
  const { payoutAccount } = await import("@/server/cod/payouts");
  const { codDashboard } = await import("@/server/cod/dashboard");
  const { CodRemittanceView } = await import("@/components/billing/CodRemittanceView");
  // one period for the tiles, the order lists, the payouts list and the Excel (owner 2026-12-05)
  const range = (await import("@/lib/cod-period")).codRange(sp.period, sp.from, sp.to);
  const d = await codDashboard({ orgId, from: range ? new Date(`${range.from}T00:00:00+05:30`) : undefined, to: range ? new Date(`${range.to}T23:59:59+05:30`) : undefined, q: sp.q });
  const bank = await payoutAccount(orgId);
  const db = await getDb();
  const [w] = await db.select({ bal: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const owed = Math.max(0, -(w?.bal ?? 0));
  return (
    <>
      <div className={`card mb12 ${bank ? "" : "cj-nobank"}`} style={{ padding: "10px 14px" }}>
        {bank ? <span className="small">COD is paid to <b>{bank.holderName}</b> · ••••{bank.last4} · {bank.ifsc} <Link className="link-navy small" href="/portal/settings/cod-bank/" style={{ marginLeft: 8 }}>Change</Link></span>
          : <span className="small"><b>Your COD cannot be paid: no bank account added.</b> Add your bank account to receive COD payouts. <Link className="link-navy small" href="/portal/settings/cod-bank/">Add bank account</Link></span>}
      </div>
      {owed > 0 && (
        <div className="card mb12 bl-orange" style={{ padding: "10px 14px" }}>
          <span className="small">Your wallet is <b>−{formatINR(owed)}</b> (for example after a weight-discrepancy charge). It is recovered from your next COD payout (shown as Wallet Used), or you can recharge your wallet.</span>
        </div>
      )}
      <CodTiles orgId={orgId} stage={sp.stage} range={range} />
      <CodRemittanceView d={d} hideTiles early={await (await import("@/server/early-cod")).earlyCodOffered(orgId)} base="/portal/billing/cod-remittance/" csv={(id) => `/api/portal/cod/payouts/${id}/orders?format=xlsx`} pdf={(id) => `/api/portal/cod/payouts/${id}/orders?format=pdf`} filters={{ from: sp.from, to: sp.to, q: sp.q }} />
      {c.rows.length > 0 && (
        <details className="card p0 mt12">
          <summary className="b small card-h" style={{ cursor: "pointer" }}>All COD orders ({c.rows.length})</summary>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Order</th><th>AWB</th><th>Shipment status</th><th style={R}>COD amount</th><th>Reconciliation</th><th>Payout ref.</th></tr></thead>
            <tbody>{c.rows.map((r) => <tr key={r.orderId}><td><Link className="link-navy small" href={`/portal/orders/${r.orderId}/`}>{r.orderNumber}</Link></td><td className="mono tiny">{r.awb}</td><td className="small">{r.status.replace(/_/g, " ")}</td><td style={R}>{formatINR(r.cod)}</td><td><span className={`chip ${r.state === "Remitted" ? "c-active" : r.state === "Scheduled" ? "c-pending" : r.state === "Not collectable" ? "c-draft" : "c-pending"}`}>{r.state}</span></td><td className="small mono">{r.remittance?.reference ?? (r.remittance ? `due ${d2(r.remittance.expectedPayoutAt)}` : "—")}</td></tr>)}</tbody>
          </table></div>
        </details>
      )}
    </>
  );
}

const d2 = (x: Date) => x.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" });

async function Recharges({ orgId }: { orgId: string }) {
  const rows = await rechargesOf(orgId);
  if (!rows.length) return <Empty text="No recharges yet. Use Recharge above to add money to your wallet." />;
  return (
    <div className="card p0 tbl-wrap"><table className="tbl">
      <thead><tr><th>Date</th><th>Request / reference</th><th>Method</th><th style={R}>Wallet credit</th><th style={R}>Paid</th><th style={R}>Discount</th><th>Status</th><th /></tr></thead>
      <tbody>{rows.map((r) => {
        const st = rechargeStatus(r.status);
        return (
          <tr key={r.id}>
            <td className="small">{dt(r.createdAt)}</td>
            <td className="small"><span className="b mono">{r.requestNumber ?? "—"}</span><div className="tiny mono muted">{r.utr ?? r.razorpayPaymentId ?? r.providerPaymentId ?? r.razorpayOrderId ?? r.id}</div></td>
            <td className="small">{METHOD_LABEL[r.method] ?? r.method}</td>
            <td style={R} className="b">{formatINR(r.amountPaise)}</td>
            <td style={R} className="small">{r.paidPaise != null ? formatINR(r.paidPaise) : r.payablePaise != null ? formatINR(r.payablePaise) : "—"}</td>
            <td style={R} className="small">{r.discountPaise ? formatINR(r.discountPaise) : "—"}</td>
            <td><span className={`chip ${st.chip}`}>{st.label}</span></td>
            <td className="row" style={{ gap: 6 }}><Link className="btn btn-sm btn-outline" href={`/portal/billing/recharges/${r.id}/`}>View</Link>{r.ticketId && <Link className="btn btn-sm btn-outline" href={`/portal/support/${r.ticketId}/`}>Ticket</Link>}</td>
          </tr>
        );
      })}</tbody>
    </table></div>
  );
}

async function Docs({ orgId, kind }: { orgId: string; kind: "invoice" | "credit_note" | "debit_note" }) {
  const rows = await documentsOf(orgId, kind);
  const label = kind === "invoice" ? "invoices" : kind === "credit_note" ? "credit notes" : "debit notes";
  if (!rows.length) return <Empty text={kind === "invoice" ? "No invoices yet. Vishwaship issues a tax invoice for each billing period; each month's invoice (all AWBs and services) is issued on the 1st and emailed to you." : `No ${label} yet.`} />;
  return (
    <div className="card p0 tbl-wrap"><table className="tbl">
      <thead><tr><th>Date</th><th>Number</th>{kind === "invoice" ? <th>Period</th> : <th>Reason</th>}{kind !== "invoice" && <th>Related</th>}<th style={R}>Taxable</th><th style={R}>GST</th><th style={R}>Total</th><th /></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.id}>
          <td className="small">{d(r.docDate)}</td><td className="small mono b">{r.number}</td>
          {kind === "invoice" ? <td className="small">{r.periodFrom ? <>{d(r.periodFrom)} – {d(r.periodTo)}</> : <>Shipment <span className="mono">{(r.lines as Array<{ awb?: string | null }>)?.[0]?.awb ?? ""}</span></>}</td> : <td className="small">{r.reason ?? "—"}</td>}
          {kind !== "invoice" && <td className="tiny mono muted">{r.refType ? `${r.refType} ${r.refId ?? ""}` : "—"}</td>}
          <td style={R} className="small">{formatINR(r.taxablePaise)}</td><td style={R} className="small">{formatINR(r.gstPaise)}</td><td style={R} className="small b">{formatINR(r.totalPaise)}</td>
          <td style={{ whiteSpace: "nowrap" }}><a className="btn btn-sm btn-outline" href={`/portal/billing/document/${r.id}/`} target="_blank" rel="noreferrer"><Printer size={14} /> View</a>{" "}<a className="btn btn-sm btn-outline" href={`/api/portal/billing/gst/document/${r.id}?download=1`}><Download size={14} /> PDF</a>{kind === "invoice" && <>{" "}<a className="btn btn-sm btn-outline" href={`/api/portal/billing/gst/document/${r.id}/awb`}><Download size={14} /> AWB details</a></>}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

async function Credits({ orgId, balance, wallet }: { orgId: string; balance: number; wallet: number }) {
  const db = await getDb();
  const packs = await db.select().from(schema.creditPacks).where(eq(schema.creditPacks.active, true)).orderBy(asc(schema.creditPacks.sort));
  const [gst] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "gst_bps"));
  const hist = await creditHistory(orgId);
  const [price, cod, costs] = await Promise.all([creditPrice(), codSettings(), getSetting("notification_credit_cost", { whatsapp: 1 } as Record<string, number>)]);
  return (
    <>
      <BuyCredits balance={balance} walletPaise={wallet} gstBps={Number(gst?.value ?? 1800)} packs={packs.map((p) => ({ id: p.id, credits: p.credits, unitPricePaise: p.unitPricePaise }))}
        price={price} perMessage={{ cod: cod.credits, whatsapp: Number(costs.value.whatsapp ?? 1) }} />
      <div className="card p0 tbl-wrap mt12">
        <table className="tbl">
          <thead><tr><th>Date</th><th>Type</th><th>Event</th><th>Reference</th><th style={R}>Credits</th><th style={R}>Balance</th><th style={R}>Paid</th></tr></thead>
          <tbody>
            {hist.length === 0 && <tr><td colSpan={7} className="muted small center">No credit activity yet.</td></tr>}
            {hist.map((h) => <tr key={h.id}><td className="small">{dt(h.createdAt)}</td><td className="small">{h.type}</td><td className="small">{h.event || "—"}</td><td className="tiny mono muted">{h.orderId ? <Link className="link-navy" href={`/portal/orders/${h.orderId}/`}>{h.refId}</Link> : h.refId ?? "—"}</td><td style={R} className={h.credits > 0 ? "t-credit b" : "t-debit b"}>{h.credits > 0 ? "+" : ""}{h.credits}</td><td style={R} className="small">{h.balanceAfter}</td><td style={R} className="small">{h.pricePaise ? formatINR(h.pricePaise + (h.gstPaise ?? 0)) : "—"}</td></tr>)}
          </tbody>
        </table>
      </div>
      <p className="small mt8"><Link className="link" href="/portal/notifications/">Notification settings →</Link></p>
    </>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  return { title: `${SECTIONS[section as Section]?.title ?? "Billing"} — Vishwaship` };
}
