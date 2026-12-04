import { and, desc, eq, isNull, sql, gt, inArray } from "drizzle-orm";
import { CheckCircle2, Download } from "lucide-react";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { CodPayTable, type PayRow } from "@/components/admin/CodPayTable";
import { CodReceiptImport } from "@/components/admin/CodReceiptImport";
import { payoutPreview } from "@/server/cod/payouts";
import { codSummary, pickLines, type CodLine } from "@/server/cod/center";
import { CodStageList } from "@/components/billing/CodStageList";
import { CodPeriodBar } from "@/components/billing/CodPeriodBar";
import { codRange, codRangeQuery } from "@/lib/cod-period";
import Link from "next/link";
import { payoutRef } from "@/server/cod/statement";
import { RECEIPT_LABEL, type ReceiptStatus } from "@/server/cod/receipts";
import { formatINR } from "@/lib/money";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { EARLY_COD_RULE, earlyCodApprovedOrgs, earlyCodTerms } from "@/server/early-cod";
import { shipmozoCodStatus } from "@/server/cod/shipmozo-cod";
import { delhiveryCodMails } from "@/server/cod/delhivery-mail";

const d = (x: Date | null) => x?.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) ?? "—";
const dayLabel = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const ist = (x: Date) => new Date(x.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/**
 * Admin → COD Remittance (rebuilt 2026-12-02 at the owner's request): one dashboard for paying clients their COD.
 *   Tiles: COD in transit · delivered, courier not paid yet · received from couriers (to pay) · to pay now · paid so far
 *   Pay to customers: today's payouts (made automatically each morning) → NEFT Excel → UTR → "Pay to customer"
 *     (one by one, ticked with one batch ref, or the NEFT file back with UTRs) → each client gets the statement email.
 *   COD by customer, upcoming payout days, courier COD received / to check, payout history, Early COD.
 * Money rules are unchanged (cod/payouts.ts): COD is paid after the courier pays it, Wed/Sat, Early COD on D+N, with the
 * Online Store fee, Early COD fee + GST and negative-wallet dues deducted; each shipment is paid once.
 */
export default async function AdminCodRemittance({ searchParams }: { searchParams: Promise<{ stage?: string; org?: string; period?: string; from?: string; to?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("finance.read");
  const remit = can(s.role, "cod.remit");
  const termsWrite = can(s.role, "finance.adjust");
  const db = await getDb();
  // owner 2026-12-05: COD of a period (this week / month / quarter … or dates) — tiles, order lists and Excel
  const range = codRange(sp.period, sp.from, sp.to);
  const rq = codRangeQuery(range);
  const sum = await codSummary({ range });
  const P = schema.codRemittances;
  const scheduled = await db.select({ r: P, name: schema.orgs.businessName, a: schema.orgPayoutAccounts }).from(P).innerJoin(schema.orgs, eq(schema.orgs.id, P.orgId))
    .leftJoin(schema.orgPayoutAccounts, eq(schema.orgPayoutAccounts.orgId, P.orgId)).where(and(eq(P.status, "scheduled"), gt(P.netPaise, 0))).orderBy(desc(P.netPaise));
  const itemCounts = scheduled.length ? await db.select({ id: schema.codRemittanceItems.remittanceId, n: sql<number>`count(*)::int` }).from(schema.codRemittanceItems).where(inArray(schema.codRemittanceItems.remittanceId, scheduled.map((x) => x.r.id))).groupBy(schema.codRemittanceItems.remittanceId) : [];
  const nItems = new Map(itemCounts.map((c) => [c.id, Number(c.n)]));
  const payRows: PayRow[] = scheduled.map(({ r, name, a }) => ({
    id: r.id, ref: payoutRef(r.id), orgId: r.orgId, client: name, orders: nItems.get(r.id) ?? 0, grossPaise: r.grossPaise, feesPaise: Math.max(0, r.deductionsPaise - r.walletOffsetPaise), duesPaise: r.walletOffsetPaise,
    netPaise: r.netPaise, due: ist(r.expectedPayoutAt), early: r.earlyCod, note: r.deductionNote, bank: a ? { holderName: a.holderName, last4: a.accountLast4, ifsc: a.ifsc } : null,
  }));
  const ready = (await payoutPreview()).filter((p) => p.shipments.length);
  const readyNotMade = ready.filter((p) => !p.blocked);
  const noBank = ready.filter((p) => p.blocked === "No payout bank account");

  // COD by customer
  const byOrg = new Map<string, { name: string; inTransit: number; awaiting: number; courierPaid: number; processing: number; next: string | null }>();
  for (const l of sum.lines as CodLine[]) {
    if (l.bucket === "paid") continue;
    const o = byOrg.get(l.orgId) ?? { name: l.client, inTransit: 0, awaiting: 0, courierPaid: 0, processing: 0, next: null };
    if (l.bucket === "in_transit") o.inTransit += l.codPaise;
    else if (l.bucket === "awaiting_courier") o.awaiting += l.codPaise;
    else if (l.bucket === "processing") o.processing += l.codPaise;
    else o.courierPaid += l.codPaise;
    if (l.payOn && (l.bucket === "ready" || l.bucket === "upcoming" || l.bucket === "processing") && (!o.next || l.payOn < o.next)) o.next = l.payOn;
    byOrg.set(l.orgId, o);
  }
  const orgRows = [...byOrg.entries()].sort((a, b) => (b[1].courierPaid + b[1].processing + b[1].awaiting + b[1].inTransit) - (a[1].courierPaid + a[1].processing + a[1].awaiting + a[1].inTransit));

  const toCheck = await db.select({ r: schema.codReceipts, name: schema.orgs.businessName }).from(schema.codReceipts).leftJoin(schema.orgs, eq(schema.orgs.id, schema.codReceipts.orgId))
    .where(inArray(schema.codReceipts.status, ["short", "excess", "unknown_awb", "not_cod"])).orderBy(desc(schema.codReceipts.createdAt)).limit(100);
  const imports = await db.select().from(schema.codReceiptImports).orderBy(desc(schema.codReceiptImports.createdAt)).limit(8);
  const smz = await shipmozoCodStatus();
  const { last: dlv, mails: dlvMails, pending: dlvPending } = await delhiveryCodMails();
  const [mailFail] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.emailLogs).where(and(eq(schema.emailLogs.event, "cod_remittance_paid"), eq(schema.emailLogs.status, "failed")));
  const history = await db.select({ r: P, name: schema.orgs.businessName }).from(P).innerJoin(schema.orgs, eq(schema.orgs.id, P.orgId)).where(inArray(P.status, ["paid", "cancelled"])).orderBy(desc(P.createdAt)).limit(200);
  const pending = await db.select({ orgId: schema.shipments.orgId, name: schema.orgs.businessName, n: sql<number>`count(*)::int`, cod: sql<number>`coalesce(sum(${schema.orders.codAmountPaise}),0)::bigint` })
    .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
    .leftJoin(schema.codRemittanceItems, eq(schema.codRemittanceItems.shipmentId, schema.shipments.id))
    .where(and(gt(schema.orders.codAmountPaise, 0), eq(schema.shipments.status, "delivered"), isNull(schema.codRemittanceItems.shipmentId)))
    .groupBy(schema.shipments.orgId, schema.orgs.businessName);
  const subs = await db.select({ e: schema.earlyCodSubscriptions, name: schema.orgs.businessName }).from(schema.earlyCodSubscriptions).innerJoin(schema.orgs, eq(schema.orgs.id, schema.earlyCodSubscriptions.orgId)).orderBy(desc(schema.earlyCodSubscriptions.startedAt)).limit(100);
  const terms = await earlyCodTerms();
  // Early COD only for accounts Vishwaship turned it on for (owner 2026-12-05)
  const earlyOn = await earlyCodApprovedOrgs();
  const activeEarly = new Set(subs.filter((x) => x.e.status === "active" && earlyOn.has(x.e.orgId)).map((x) => x.e.orgId));
  const onNames = earlyOn.size ? await db.select({ id: schema.orgs.id, name: schema.orgs.businessName }).from(schema.orgs).where(inArray(schema.orgs.id, [...earlyOn])) : [];
  // accounts that meet the rule (older than 3 months, average 500+ orders a month dispatched in the last 3 months) and do not have it yet
  const since90 = new Date(Date.now() - EARLY_COD_RULE.days * 86400_000);
  const meetRule = (await db.select({ id: schema.orgs.id, name: schema.orgs.businessName, n: sql<number>`count(*)::int` }).from(schema.shipments).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
    .where(and(eq(schema.shipments.bookingStatus, "confirmed"), gt(schema.shipments.createdAt, since90), sql`${schema.orgs.createdAt} <= ${since90}`))
    .groupBy(schema.orgs.id, schema.orgs.businessName).having(sql`count(*) >= ${EARLY_COD_RULE.perMonth * EARLY_COD_RULE.months}`)).filter((o) => !earlyOn.has(o.id));
  const inDays = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  const x = (which: string, orgId?: string) => `/api/admin/cod/export?which=${which}${orgId ? `&orgId=${orgId}` : ""}${rq}`;
  const payNow = payRows.reduce((t, r) => t + r.netPaise, 0);

  // problems that stop or delay a payout — each one with what to do (owner: "a skipped step must show an error")
  // only a COD order of ours where the courier paid a different amount blocks a payout; AWBs not ours just sit in the list
  const mismatch = toCheck.filter(({ r }) => r.status === "short" || r.status === "excess");
  const lateDays = 15;
  const late = (sum.lines as CodLine[]).filter((l) => l.bucket === "awaiting_courier" && l.deliveredAt && Date.now() - l.deliveredAt.getTime() > lateDays * 86400_000);
  const noBankAll = [...payRows.filter((r) => !r.bank).map((r) => ({ orgId: r.orgId, name: r.client, paise: r.netPaise, orders: r.orders })), ...noBank.map((p) => ({ orgId: p.orgId, name: p.name, paise: p.netPaise, orders: p.shipments.length }))]
    .filter((v, i, a) => a.findIndex((y) => y.orgId === v.orgId) === i);
  const syncBad = !!smz.last && !smz.last.ok;
  const dlvBad = !!dlv && !dlv.ok;
  const mailBad = Number(mailFail?.n ?? 0);
  const bankForm = (orgId: string) => <details><summary className="link-navy small" style={{ cursor: "pointer" }}>Add bank account</summary><AdminOpForm op="payout_account_set" submit="Save bank account" disabled={!termsWrite} fields={[{ name: "orgId", label: "", type: "hidden", value: orgId }, { name: "holderName", label: "Account holder name" }, { name: "accountNumber", label: "Account number" }, { name: "ifsc", label: "IFSC" }, { name: "bankName", label: "Bank name" }]} /></details>;
  type Step = { key: string; stage: string; title: string; paise: number; orders: number; note: string; state: "ok" | "warn" | "bad" | "idle"; href?: string };
  const steps: Step[] = [
    { key: "1", stage: "in_transit", title: "In transit", paise: sum.inTransit.paise, orders: sum.inTransit.orders, note: "COD in the market — not delivered yet", state: sum.inTransit.orders ? "ok" : "idle", href: x("in_transit") },
    { key: "2", stage: "awaiting_courier", title: "Delivered", paise: sum.awaitingCourier.paise, orders: sum.awaitingCourier.orders, note: late.length ? `${late.length} waiting over ${lateDays} days for the courier` : "waiting for the courier to pay us", state: late.length ? "warn" : sum.awaitingCourier.orders ? "ok" : "idle", href: x("awaiting_courier") },
    { key: "3", stage: "courier_paid", title: "Courier paid us", paise: sum.courierPaid.paise, orders: sum.courierPaid.orders, note: syncBad ? "Shipmozo sync has a problem" : mismatch.length ? `${mismatch.length} AWB amount(s) to check` : sum.next ? `next payout ${dayLabel(sum.next.day)}` : "goes into the next Wed / Sat payout", state: syncBad || mismatch.length ? "bad" : sum.courierPaid.orders ? "ok" : "idle", href: x("courier_paid") },
    { key: "4", stage: "processing", title: "Pay customers", paise: payNow, orders: payRows.reduce((t, r) => t + r.orders, 0), note: noBankAll.length ? `${noBankAll.length} customer(s) without a bank account` : payRows.length ? `${payRows.length} customer(s) — transfer and enter UTR` : "nothing to pay now", state: noBankAll.length ? "bad" : payRows.length ? "warn" : "idle" },
    { key: "5", stage: "paid", title: "Paid", paise: sum.paid.paise, orders: sum.lines.filter((l) => l.bucket === "paid").length, note: mailBad ? `${mailBad} statement email(s) failed` : `${sum.paid.payouts} payout(s) · statement emailed`, state: mailBad ? "bad" : sum.paid.payouts ? "ok" : "idle", href: x("paid") },
  ];
  const problems = noBankAll.length + (syncBad ? 1 : 0) + (dlvBad ? 1 : 0) + (mismatch.length ? 1 : 0) + (mailBad ? 1 : 0) + (late.length ? 1 : 0);

  return (
    <>
      <div className="page-h"><div><h1>COD Remittance</h1><p className="small muted" style={{ margin: "4px 0 0" }}>COD of all customers in one place. Payouts for the COD the couriers have paid are made automatically every morning (Wednesday &amp; Saturday; Early COD on its day). You only download the NEFT file, transfer, and press <b>Pay to customer</b> with the UTR.</p></div></div>

      <CodPeriodBar action="/admin/cod-remittance/" range={range} excel={x("all")} />
      <ol className="cj mb16" aria-label="COD journey">
        {steps.map((st) => (
          <li key={st.key} className={`cj-step cj-${st.state}${sp.stage === st.stage ? " cj-on" : ""}`}>
            <Link className="cj-link" href={sp.stage === st.stage ? `/admin/cod-remittance/?${rq.slice(1)}` : `/admin/cod-remittance/?stage=${st.stage}${rq}#cod-list`} aria-label={`${st.title}: see the orders`}>
              <span className="cj-n">{st.state === "bad" ? "!" : st.key}</span>
              <b className="cj-t">{st.title}</b>
              <span className="cj-v">{formatINR(st.paise)}</span>
              <span className="cj-o">{st.orders} order{st.orders === 1 ? "" : "s"}</span>
              <small className="cj-note">{st.note}</small>
              <span className="cj-view">{sp.stage === st.stage ? "Hide orders ▴" : "View orders ▾"}</span>
            </Link>
            {st.href && <a className="cr-dl" href={st.href}><Download size={12} /> Excel</a>}
          </li>
        ))}
      </ol>
      {(() => {
        const ok = ["in_transit", "awaiting_courier", "courier_paid", "processing", "paid", "all"].includes(sp.stage ?? "");
        if (!ok && !sp.org) return null;
        const stage = ok ? sp.stage! : "all";
        let ls = stage === "processing" ? (sum.lines as CodLine[]).filter((l) => l.bucket === "processing") : pickLines(sum.lines as CodLine[], stage, sum.next?.day ?? null);
        if (stage === "all") ls = (sum.lines as CodLine[]).filter((l) => l.bucket !== "paid");
        if (sp.org) ls = ls.filter((l) => l.orgId === sp.org);
        const who = sp.org ? (ls[0]?.client ?? byOrg.get(sp.org)?.name ?? "Customer") : null;
        const title = `${steps.find((x) => x.stage === stage)?.title ?? "Open COD orders"}${who ? ` — ${who}` : " — all customers"}`;
        return <CodStageList lines={ls} title={title} admin excel={x(stage === "processing" ? "courier_paid" : stage, sp.org)} closeHref={`/admin/cod-remittance/?${rq.slice(1)}`} orderHref={(l) => `/admin/shipments/${l.shipmentId}/`} />;
      })()}

      {problems === 0 ? <p className="cj-allok mb16"><CheckCircle2 size={18} aria-hidden /> Everything is on track — no COD step is stuck.</p> : (
        <section className="card mb16 cj-problems" aria-label="Problems to fix">
          <h2 className="b" style={{ fontSize: 16, margin: "0 0 8px" }}>Fix these so every customer gets paid ({problems})</h2>
          <ul>
            {noBankAll.map((b) => <li key={b.orgId}><span><b>{b.name}</b> has no COD bank account — <b>{formatINR(b.paise)}</b> ({b.orders} orders) cannot be paid.</span>{bankForm(b.orgId)}</li>)}
            {syncBad && <li><span><b>Shipmozo COD sync:</b> {smz.last!.message}</span><AdminOpForm op="cod_shipmozo_sync" submit="Try again" disabled={!remit} fields={[]} /></li>}
            {dlvBad && <li><span><b>Delhivery COD mail:</b> {dlv!.message}</span><AdminOpForm op="cod_delhivery_mail_sync" submit="Try again" disabled={!remit} fields={[]} /></li>}
            {mismatch.length > 0 && <li><span><b>{mismatch.length} AWB(s)</b>: the courier paid a different amount than the order&apos;s COD. They are not paid until you accept the amount.</span><a className="link-navy small" href="#check">Check</a></li>}
            {late.length > 0 && <li><span><b>{late.length} delivered order(s)</b> ({formatINR(late.reduce((t, l) => t + l.codPaise, 0))}) waiting over {lateDays} days for the courier&apos;s COD — follow up with the courier.</span><a className="link-navy small" href={x("awaiting_courier")}>Excel</a></li>}
            {mailBad > 0 && <li><span><b>{mailBad} remittance email(s)</b> failed. They retry automatically.</span><a className="link-navy small" href="/admin/settings/email/">Email logs</a></li>}
          </ul>
        </section>
      )}

      <section className="card p0 mb16" id="pay">
        <div className="row between card-h" style={{ gap: 8, flexWrap: "wrap" }}>
          <h2 className="b" style={{ fontSize: 16, margin: 0 }}>Pay to customers</h2>
          {readyNotMade.length > 0 && <AdminOpForm op="cod_run" disabled={!remit} submit={`Add today's due COD · ${readyNotMade.length} customer${readyNotMade.length === 1 ? "" : "s"} · ${formatINR(readyNotMade.reduce((t, p) => t + p.netPaise, 0))}`} confirmText={`Make payouts now for ${readyNotMade.length} customer(s)? They are also made automatically at 10 AM.`} fields={[]} />}
        </div>
        <div style={{ padding: "0 16px 16px" }}><CodPayTable rows={payRows} canPay={remit} /></div>
      </section>

      <div className="split mb16" style={{ gap: 16, alignItems: "start" }}>
        <section className="card p0">
          <h2 className="b small card-h" style={{ margin: 0 }}>Next payout days</h2>
          {sum.upcomingDays.length === 0 ? <p className="small muted" style={{ padding: 16 }}>Nothing scheduled. COD is added here once a courier pays it.</p> : (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Day</th><th className="num">Customers</th><th className="num">Orders</th><th className="num">To pay</th></tr></thead>
              <tbody>{sum.upcomingDays.map((u) => <tr key={u.day}><td className="small b">{dayLabel(u.day)}</td><td className="num">{u.clients}</td><td className="num">{u.orders}</td><td className="num b">{formatINR(u.netPaise)}</td></tr>)}</tbody></table></div>
          )}
          <p className="tiny muted" style={{ padding: "8px 16px", margin: 0 }}>Amounts are after the Online Store fee, Early COD fee + GST and negative-wallet dues.</p>
        </section>
        <section className="card p0">
          <h2 className="b small card-h" style={{ margin: 0 }}>Courier COD received</h2>
          <div style={{ padding: "0 16px 12px" }}>
            <p className="small" style={{ margin: "0 0 6px" }}><b>Delhivery:</b> its COD mails are listed below (read every hour from your mailbox); upload each mail&apos;s file. <b>Velocity:</b> from its COD API every 2 hours. <b>Shipmozo:</b> read from the Shipmozo panel every 2 hours (uses the panel login saved in Weight Disputes).</p>
            <div className={`note small mb12 ${smz.last && !smz.last.ok ? "bl-orange" : ""}`} style={{ padding: "8px 10px" }}>
              <b>Shipmozo COD sync:</b> {smz.last ? <>{smz.last.ok ? "OK" : "Problem"} · {d(new Date(smz.last.at))} {new Date(smz.last.at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} — {smz.last.message}{smz.last.shipmozoPaidPaise != null && <div className="tiny muted">Shipmozo says it paid {formatINR(smz.last.shipmozoPaidPaise)} (last 60 days) · matched to AWBs here: {formatINR(smz.last.matchedPaise ?? 0)} (report files arrive a little after each remittance)</div>}{smz.last.seen && <div className="tiny muted">Shipmozo answered: remittances {smz.last.seen.remRows ?? 0} row(s){smz.last.seen.remMessage ? ` ("${smz.last.seen.remMessage}")` : ""}, reply keys [{(smz.last.seen.remReply ?? []).join(", ")}], statuses [{(smz.last.seen.statuses ?? []).join(", ")}] · reports {smz.last.seen.repRows ?? 0} row(s), types [{(smz.last.seen.reportTypes ?? []).join(", ")}]{smz.last.fields?.remittance?.length ? ` · remittance fields: ${smz.last.fields.remittance.join(", ")}` : ""}{smz.last.fields?.report?.length ? ` · report fields: ${smz.last.fields.report.join(", ")}` : ""}</div>}</> : "not run yet"}
              <div className="row wrap" style={{ gap: 6, marginTop: 6 }}><AdminOpForm op="cod_shipmozo_sync" submit="Sync Shipmozo COD now" disabled={!remit} fields={[]} /><AdminOpForm op="cod_shipmozo_sync" submit="Test (read only)" disabled={!remit} fields={[]} extra={{ commit: false }} /></div>
            </div>
            <div className={`note small mb12 ${dlvBad ? "bl-orange" : ""}`} style={{ padding: "8px 10px" }}>
              <div className="row between wrap" style={{ gap: 6 }}>
                <span><b>Delhivery COD mails — file not uploaded yet:</b> {dlvPending.length ? `${dlvPending.length} mail(s)` : "none ✓"}</span>
                <AdminOpForm op="cod_delhivery_mail_sync" submit="Sync" disabled={!remit} fields={[]} />
              </div>
              <div className="tiny muted">{dlv ? <>Last checked {d(new Date(dlv.at))} {new Date(dlv.at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} — {dlv.message}</> : "Checked every hour."}{dlvMails.length ? ` · ${dlvMails.length} mail(s) in 45 days, last on ${dlvMails[0].day ?? "—"}` : ""}</div>
              {dlvPending.length > 0 && (
                <div className="tbl-wrap" style={{ marginTop: 6 }}><table className="tbl"><thead><tr><th>Date</th><th>Remittance no.</th><th className="num">Amount</th><th>UTR</th><th>File</th></tr></thead>
                  <tbody>{dlvPending.map((m) => <tr key={m.ref}><td className="tiny b">{m.day ?? "—"}</td><td className="mono tiny">{m.ref}</td><td className="num tiny b">{m.amountPaise != null ? formatINR(m.amountPaise) : "—"}</td><td className="mono tiny">{m.utr ?? "—"}</td>
                    <td className="tiny">{m.link ? <a className="link-navy" href={m.link} target="_blank" rel="noopener noreferrer">Download</a> : "open the mail"}</td></tr>)}</tbody></table></div>
              )}
              <div className="tiny muted" style={{ marginTop: 4 }}>Download the file, then upload it below in &ldquo;COD received from the courier&rdquo;. The mail leaves this list once its file is recorded.</div>
            </div>
            {Number(mailFail?.n ?? 0) > 0 && <p className="small t-debit b" style={{ margin: "0 0 6px" }}>{mailFail!.n} remittance email(s) failed — they retry automatically; see Settings → Email &amp; Sign-in → Email Logs.</p>}
            {imports.some((i) => i.source !== "delhivery_mail") && <p className="tiny muted" style={{ margin: 0 }}>Files uploaded: {imports.filter((i) => i.source !== "delhivery_mail").slice(0, 3).map((i) => `${d(i.createdAt)} ${i.fileName ?? "file"} (${i.matched} ok${i.flagged ? `, ${i.flagged} to check` : ""}, ${formatINR(i.totalPaise)})`).join(" · ")}</p>}
            {mismatch.length > 0 && <p className="small t-debit b" style={{ margin: "6px 0 0" }}><a href="#check">{mismatch.length} AWB{mismatch.length === 1 ? "" : "s"} where the courier paid a different amount — check</a></p>}
          </div>
        </section>
      </div>

      <section className="card p0 mb16">
        <div className="row between card-h" style={{ gap: 8, flexWrap: "wrap" }}><h2 className="b" style={{ fontSize: 16, margin: 0 }}>COD by customer</h2><a className="btn btn-sm btn-outline" href={x("all")}><Download size={14} /> All COD orders (Excel)</a></div>
        {orgRows.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No open COD.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th className="num">In transit</th><th className="num">Delivered, courier not paid</th><th className="num">Courier paid</th><th className="num">In today&apos;s payout</th><th>Next pay day</th><th>Excel</th></tr></thead>
            <tbody>{orgRows.map(([id, o]) => (
              <tr key={id}><td className="small b">{o.name}{activeEarly.has(id) && <span className="chip c-pending" style={{ marginLeft: 6 }}>Early COD</span>}</td>
                <td className="num">{o.inTransit ? formatINR(o.inTransit) : "—"}</td><td className="num">{o.awaiting ? formatINR(o.awaiting) : "—"}</td><td className="num">{o.courierPaid ? formatINR(o.courierPaid) : "—"}</td><td className="num">{o.processing ? formatINR(o.processing) : "—"}</td>
                <td className="small">{o.next ? dayLabel(o.next) : "—"}</td><td style={{ whiteSpace: "nowrap" }}><Link className="link-navy small" href={`/admin/cod-remittance/?org=${id}${rq}#cod-list`}>View</Link> · <a className="link-navy small" href={x("all", id)}><Download size={12} /> Orders</a></td></tr>
            ))}</tbody></table></div>
        )}
      </section>

      <details className="card mb16 bill-recharge" id="check" open={mismatch.length > 0}>
        <summary>Courier COD — upload a file and check differences{toCheck.length ? ` (${toCheck.length} to check)` : ""}</summary>
        <div style={{ padding: "0 14px 14px" }}>
          <CodReceiptImport />
          {toCheck.length > 0 && (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>AWB</th><th>Customer</th><th className="num">Order COD</th><th className="num">Courier paid</th><th>UTR</th><th>Issue</th><th>Action</th></tr></thead>
              <tbody>{toCheck.map(({ r, name }) => (
                <tr key={r.id}><td className="mono tiny">{r.awb}</td><td className="small">{name ?? "—"}</td><td className="num small">{r.expectedPaise != null ? formatINR(r.expectedPaise) : "—"}</td><td className="num small b">{formatINR(r.amountPaise)}</td><td className="mono tiny">{r.utr ?? "—"}</td>
                  <td><span className="chip c-pending">{RECEIPT_LABEL[r.status as ReceiptStatus] ?? r.status}</span></td>
                  <td>{remit && r.shipmentId && (r.status === "short" || r.status === "excess") ? <AdminOpForm op="cod_receipt_accept" submit={`Pay customer ${formatINR(r.amountPaise)}`} confirmText={`Pay the customer ${formatINR(r.amountPaise)} for AWB ${r.awb} (what the courier paid)?`} fields={[{ name: "id", label: "", type: "hidden", value: r.id }]} /> : <span className="tiny muted">—</span>}</td></tr>
              ))}</tbody></table></div>
          )}
        </div>
      </details>

      <details className="card mb16 bill-recharge">
        <summary>Payout history ({history.length})</summary>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Created</th><th>Customer</th><th>Ref</th><th className="num">COD</th><th className="num">Deductions</th><th className="num">Net</th><th>Status</th><th>UTR</th><th>Paid on</th><th>Statement</th></tr></thead>
          <tbody>{history.map(({ r, name }) => (
            <tr key={r.id}><td className="small">{d(r.createdAt)}</td><td className="small">{name}{r.earlyCod && <span className="chip c-pending" style={{ marginLeft: 6 }}>Early</span>}</td><td className="mono tiny">{payoutRef(r.id)}</td><td className="num small">{formatINR(r.grossPaise)}</td><td className="num small" title={r.deductionNote ?? ""}>{formatINR(r.deductionsPaise)}</td><td className="num small b">{formatINR(r.netPaise)}</td>
              <td><span className={`chip ${r.status === "paid" ? "c-active" : "c-draft"}`}>{r.status}</span></td><td className="mono tiny">{r.reference ?? "—"}</td><td className="small">{d(r.paidAt)}</td>
              <td className="small" style={{ whiteSpace: "nowrap" }}>{r.status === "paid" ? <><a className="link-navy" href={`/api/admin/cod/payouts/${r.id}/orders?format=xlsx`}>Excel</a> · <a className="link-navy" href={`/api/admin/cod/payouts/${r.id}/orders?format=pdf`}>PDF</a></> : "—"}</td></tr>
          ))}</tbody></table></div>
      </details>

      <details className="card mb16 bill-recharge">
        <summary>Cancel a payout / manual payout</summary>
        <div style={{ padding: "0 14px 14px" }}>
          <p className="small muted" style={{ margin: "0 0 8px" }}>Cancel a payout not transferred yet: its orders go back to the next payout and any wallet dues taken are returned.</p>
          {payRows.length > 0 && <div className="tbl-wrap mb12"><table className="tbl"><tbody>{payRows.map((p) => <tr key={p.id}><td className="small">{p.client} · <span className="mono tiny">{p.ref}</span></td><td className="num small">{formatINR(p.netPaise)}</td><td><AdminOpForm op="remittance_cancel" submit="Cancel payout" disabled={!remit} confirmText={`Cancel ${p.client}'s payout of ${formatINR(p.netPaise)}? Its orders return to the next payout.`} fields={[{ name: "id", label: "", type: "hidden", value: p.id }]} /></td></tr>)}</tbody></table></div>}
          <p className="small muted" style={{ margin: "0 0 8px" }}>Manual payout — pays delivered COD without waiting for the courier&apos;s record. Use only when you are sure the courier has paid.</p>
          {pending.length === 0 ? <p className="small muted">Nothing waiting.</p> : (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th className="num">Orders</th><th className="num">COD</th><th>Create payout</th></tr></thead>
              <tbody>{pending.map((p) => (
                <tr key={p.orgId}><td className="small b">{p.name}</td><td className="num">{p.n}</td><td className="num">{formatINR(Number(p.cod))}</td>
                  <td><AdminOpForm op="remittance_create" submit="Schedule payout" disabled={!remit} confirmText={`Create a payout of ${p.n} orders for ${p.name} without the courier's COD record?`}
                    fields={[{ name: "orgId", label: "", type: "hidden", value: p.orgId }, { name: "payoutDate", label: "Payout date", type: "date", value: inDays(activeEarly.has(p.orgId) ? terms.cycleDays : terms.standardCycleDays) }, { name: "early", label: "Early COD (deduct fee)", type: "checkbox", value: activeEarly.has(p.orgId) }]} /></td></tr>
              ))}</tbody></table></div>
          )}
        </div>
      </details>

      <details className="card mb16 bill-recharge">
        <summary>Early COD terms and subscriptions</summary>
        <div className="split" style={{ gap: 16, alignItems: "start", padding: "0 14px 14px" }}>
          <div>
            <h3 className="b small">Terms <span className="tiny muted">v{terms.version}</span></h3>
            <AdminOpForm op="early_cod_terms" submit="Save terms" disabled={!termsWrite} fields={[
              { name: "enabled", label: "Open for new subscriptions", type: "checkbox", value: terms.enabled, wide: true },
              { name: "feePct", label: "Fee (% of COD)", type: "number", step: "0.01", value: terms.feeBps / 100 },
              { name: "cycleDays", label: "Early payout D+", type: "number", value: terms.cycleDays },
              { name: "minDelivered", label: "Min delivered COD shipments", type: "number", value: terms.minDelivered },
              { name: "requireKyc", label: "Require approved KYC", type: "checkbox", value: terms.requireKyc },
            ]} />
          </div>
          <div>
            <h3 className="b small">Subscriptions</h3>
            {subs.length === 0 ? <p className="small muted">None yet.</p> : <ul className="plain-list">{subs.map(({ e, name }) => <li key={e.id} className="row between small"><span>{name} · {e.feeBps / 100}% · D+{e.cycleDays}</span><span className={`chip ${e.status === "active" ? "c-active" : "c-draft"}`}>{e.status}</span></li>)}</ul>}
            <h3 className="b small" style={{ marginTop: 14 }}>Turned on for</h3>
            <p className="tiny muted" style={{ margin: "0 0 6px" }}>Early COD is off for every account until you turn it on here (or Customers → customer → Features). Rule: account older than {EARLY_COD_RULE.months} months and on average {EARLY_COD_RULE.perMonth}+ orders a month dispatched in the last {EARLY_COD_RULE.months} months; customers who meet it can ask by support ticket.</p>
            {onNames.length === 0 ? <p className="small muted">No account.</p> : <ul className="plain-list">{onNames.map((o) => <li key={o.id} className="row between small"><span>{o.name}{activeEarly.has(o.id) ? " · subscribed" : " · not subscribed yet"}</span>
              <AdminOpForm op="early_cod_access" submit="Turn off" disabled={!termsWrite} confirmText={`Turn off Early COD for ${o.name}? Its subscription ends; payouts follow the standard cycle.`} fields={[{ name: "orgId", label: "", type: "hidden", value: o.id }, { name: "on", label: "", type: "hidden", value: "false" }]} /></li>)}</ul>}
            <h3 className="b small" style={{ marginTop: 14 }}>Meet the rule (not turned on)</h3>
            {meetRule.length === 0 ? <p className="small muted">No account meets it yet.</p> : <ul className="plain-list">{meetRule.map((o) => <li key={o.id} className="row between small"><span>{o.name} · {o.n} orders in {EARLY_COD_RULE.months} months</span>
              <AdminOpForm op="early_cod_access" submit="Turn on" disabled={!termsWrite} fields={[{ name: "orgId", label: "", type: "hidden", value: o.id }, { name: "on", label: "", type: "hidden", value: "true" }]} /></li>)}</ul>}
          </div>
        </div>
      </details>
    </>
  );
}
