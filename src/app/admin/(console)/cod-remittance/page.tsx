import { and, desc, eq, isNull, isNotNull, sql, gt, inArray } from "drizzle-orm";
import { CheckCircle2, Download } from "lucide-react";
import Link from "next/link";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { CodPayTable, type PayRow } from "@/components/admin/CodPayTable";
import { CodReceiptImport } from "@/components/admin/CodReceiptImport";
import { CodStageList } from "@/components/billing/CodStageList";
import { CodPeriodBar } from "@/components/billing/CodPeriodBar";
import { codRange, codRangeQuery } from "@/lib/cod-period";
import { formatINR } from "@/lib/money";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { codSummary, pickLines, type CodLine } from "@/server/cod/center";
import { delhiveryCodMails } from "@/server/cod/delhivery-mail";
import { payoutSchedule, type ScheduleRow } from "@/server/cod/payouts";
import { COURIER_LABEL, RECEIPT_LABEL, type CodCourier, type ReceiptStatus } from "@/server/cod/receipts";
import { payoutRef } from "@/server/cod/statement";
import { getDb, schema } from "@/server/db/client";
import { EARLY_COD_RULE, earlyCodApprovedOrgs, earlyCodTerms } from "@/server/early-cod";

const d = (x: Date | null) => x?.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) ?? "—";
const dayLabel = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const ist = (x: Date) => new Date(x.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);

/**
 * Admin → COD Remittance (rebuilt 2026-12-05 at the owner's request) — four questions, top to bottom:
 *   1. How much COD is in transit?           2. How much COD is delivered?
 *   3. How much have the couriers paid us?  — ONLY what staff record by uploading the courier's file (Delhivery,
 *      Shipmozo, Velocity …); every upload shows the whole file's total and what matched our orders. Nothing is
 *      recorded automatically any more.
 *   4. Who is paid how much on which date?  — the payout calendar; on its date staff press "Create payout", then
 *      transfer (NEFT file) and enter the UTR ("Pay to customer"). No payout is created automatically.
 * Money rules are unchanged (cod/payouts.ts): paid on the first Wed / Sat from the upload day (that day included), Early COD on D+N, with
 * the Online Store fee, Early COD fee + GST and negative-wallet dues deducted; each shipment is paid once.
 */
export default async function AdminCodRemittance({ searchParams }: { searchParams: Promise<{ stage?: string; org?: string; period?: string; from?: string; to?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("finance.read");
  const remit = can(s.role, "cod.remit");
  const termsWrite = can(s.role, "finance.adjust");
  const db = await getDb();
  const range = codRange(sp.period, sp.from, sp.to);
  const rq = codRangeQuery(range);
  const now = new Date();
  const today = ist(now);
  const sum = await codSummary({ range, now });
  const lines = sum.lines as CodLine[];
  const x = (which: string, orgId?: string) => `/api/admin/cod/export?which=${which}${orgId ? `&orgId=${orgId}` : ""}${rq}`;

  // ---- 1–4: the four tiles ----
  const received = pickLines(lines, "courier_paid", null);
  const receivedPaise = received.reduce((t, l) => t + l.codPaise, 0);
  type Tile = { key: string; stage: string; title: string; paise: number; orders: number; note: string; state: "ok" | "warn" | "bad" | "idle"; excel: string };
  const lateDays = 15;
  const late = lines.filter((l) => l.bucket === "awaiting_courier" && l.deliveredAt && now.getTime() - l.deliveredAt.getTime() > lateDays * 86400_000);
  const tiles: Tile[] = [
    { key: "1", stage: "in_transit", title: "In transit COD", paise: sum.inTransit.paise, orders: sum.inTransit.orders, note: "on the way — not delivered yet", state: sum.inTransit.orders ? "ok" : "idle", excel: x("in_transit") },
    { key: "2", stage: "delivered", title: "Delivered COD", paise: sum.delivered.paise, orders: sum.delivered.orders,
      note: sum.awaitingCourier.orders ? `${formatINR(sum.awaitingCourier.paise)} (${sum.awaitingCourier.orders}) not received from the courier yet${late.length ? ` · ${late.length} over ${lateDays} days` : ""}` : "all received from the couriers",
      state: late.length ? "warn" : sum.delivered.orders ? "ok" : "idle", excel: x("delivered") },
    { key: "3", stage: "courier_paid", title: "Received from couriers", paise: receivedPaise, orders: received.length, note: "recorded from the files you uploaded — to pay to customers", state: received.length ? "ok" : "idle", excel: x("courier_paid") },
    { key: "4", stage: "paid", title: "Paid to customers", paise: sum.paid.paise, orders: lines.filter((l) => l.bucket === "paid").length, note: `${sum.paid.payouts} payout(s) · UTR entered`, state: sum.paid.payouts ? "ok" : "idle", excel: x("paid") },
  ];

  // ---- uploads (staff only: an upload always has who uploaded it) ----
  const I = schema.codReceiptImports;
  const uploads = await db.select({ i: I, by: schema.users.name }).from(I).leftJoin(schema.users, eq(schema.users.id, I.createdBy))
    .where(isNotNull(I.createdBy)).orderBy(desc(I.createdAt)).limit(30);
  const [upTot] = await db.select({ n: sql<number>`count(*)::int`, file: sql<number>`coalesce(sum(${I.fileTotalPaise}),0)::bigint`, ours: sql<number>`coalesce(sum(${I.totalPaise}),0)::bigint`, old: sql<number>`count(*) filter (where ${I.fileTotalPaise} is null)::int` }).from(I).where(isNotNull(I.createdBy));
  const { mails: dlvMails, pending: dlvPending } = await delhiveryCodMails();

  // ---- payout calendar: who gets how much on which date ----
  const schedule = await payoutSchedule(now);
  const byDay = new Map<string, ScheduleRow[]>();
  for (const r of schedule) byDay.set(r.payOn, [...(byDay.get(r.payOn) ?? []), r]);
  const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));

  // ---- payouts created, waiting for the transfer + UTR ----
  const P = schema.codRemittances;
  const scheduled = await db.select({ r: P, name: schema.orgs.businessName, a: schema.orgPayoutAccounts }).from(P).innerJoin(schema.orgs, eq(schema.orgs.id, P.orgId))
    .leftJoin(schema.orgPayoutAccounts, eq(schema.orgPayoutAccounts.orgId, P.orgId)).where(and(eq(P.status, "scheduled"), gt(P.netPaise, 0))).orderBy(desc(P.netPaise));
  const itemCounts = scheduled.length ? await db.select({ id: schema.codRemittanceItems.remittanceId, n: sql<number>`count(*)::int` }).from(schema.codRemittanceItems).where(inArray(schema.codRemittanceItems.remittanceId, scheduled.map((r) => r.r.id))).groupBy(schema.codRemittanceItems.remittanceId) : [];
  const nItems = new Map(itemCounts.map((c) => [c.id, Number(c.n)]));
  const payRows: PayRow[] = scheduled.map(({ r, name, a }) => ({
    id: r.id, ref: payoutRef(r.id), orgId: r.orgId, client: name, orders: nItems.get(r.id) ?? 0, grossPaise: r.grossPaise, feesPaise: Math.max(0, r.deductionsPaise - r.walletOffsetPaise), duesPaise: r.walletOffsetPaise,
    netPaise: r.netPaise, due: ist(r.expectedPayoutAt), early: r.earlyCod, note: r.deductionNote, bank: a ? { holderName: a.holderName, last4: a.accountLast4, ifsc: a.ifsc } : null,
  }));

  // ---- things to fix ----
  const toCheck = await db.select({ r: schema.codReceipts, name: schema.orgs.businessName }).from(schema.codReceipts).leftJoin(schema.orgs, eq(schema.orgs.id, schema.codReceipts.orgId))
    .where(inArray(schema.codReceipts.status, ["short", "excess", "unknown_awb", "not_cod"])).orderBy(desc(schema.codReceipts.createdAt)).limit(100);
  const mismatch = toCheck.filter(({ r }) => r.status === "short" || r.status === "excess");
  const [mailFail] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.emailLogs).where(and(eq(schema.emailLogs.event, "cod_remittance_paid"), eq(schema.emailLogs.status, "failed")));
  const mailBad = Number(mailFail?.n ?? 0);
  const noBank = [...new Map([...payRows.filter((r) => !r.bank).map((r) => [r.orgId, { orgId: r.orgId, name: r.client }] as const), ...schedule.filter((r) => !r.bank).map((r) => [r.orgId, { orgId: r.orgId, name: r.name }] as const)]).values()];
  const problems = noBank.length + (mismatch.length ? 1 : 0) + (late.length ? 1 : 0) + (mailBad ? 1 : 0);
  const bankForm = (orgId: string) => <details><summary className="link-navy small" style={{ cursor: "pointer" }}>Add bank account</summary><AdminOpForm op="payout_account_set" submit="Save bank account" disabled={!termsWrite} fields={[{ name: "orgId", label: "", type: "hidden", value: orgId }, { name: "holderName", label: "Account holder name" }, { name: "accountNumber", label: "Account number" }, { name: "ifsc", label: "IFSC" }, { name: "bankName", label: "Bank name" }]} /></details>;

  // ---- lower sections ----
  const byOrg = new Map<string, { name: string; inTransit: number; delivered: number; received: number }>();
  for (const l of lines) {
    if (l.bucket === "paid") continue;
    const o = byOrg.get(l.orgId) ?? { name: l.client, inTransit: 0, delivered: 0, received: 0 };
    if (l.bucket === "in_transit") o.inTransit += l.codPaise; else o.delivered += l.codPaise;
    if (l.bucket === "ready" || l.bucket === "upcoming" || l.bucket === "processing") o.received += l.codPaise;
    byOrg.set(l.orgId, o);
  }
  const orgRows = [...byOrg.entries()].sort((a, b) => (b[1].delivered + b[1].inTransit) - (a[1].delivered + a[1].inTransit));
  const history = await db.select({ r: P, name: schema.orgs.businessName }).from(P).innerJoin(schema.orgs, eq(schema.orgs.id, P.orgId)).where(inArray(P.status, ["paid", "cancelled"])).orderBy(desc(P.createdAt)).limit(200);
  const pending = await db.select({ orgId: schema.shipments.orgId, name: schema.orgs.businessName, n: sql<number>`count(*)::int`, cod: sql<number>`coalesce(sum(${schema.orders.codAmountPaise}),0)::bigint` })
    .from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
    .leftJoin(schema.codRemittanceItems, eq(schema.codRemittanceItems.shipmentId, schema.shipments.id))
    .where(and(gt(schema.orders.codAmountPaise, 0), eq(schema.shipments.status, "delivered"), isNull(schema.codRemittanceItems.shipmentId)))
    .groupBy(schema.shipments.orgId, schema.orgs.businessName);
  const subs = await db.select({ e: schema.earlyCodSubscriptions, name: schema.orgs.businessName }).from(schema.earlyCodSubscriptions).innerJoin(schema.orgs, eq(schema.orgs.id, schema.earlyCodSubscriptions.orgId)).orderBy(desc(schema.earlyCodSubscriptions.startedAt)).limit(100);
  const terms = await earlyCodTerms();
  const earlyOn = await earlyCodApprovedOrgs();
  const activeEarly = new Set(subs.filter((e) => e.e.status === "active" && earlyOn.has(e.e.orgId)).map((e) => e.e.orgId));
  const onNames = earlyOn.size ? await db.select({ id: schema.orgs.id, name: schema.orgs.businessName }).from(schema.orgs).where(inArray(schema.orgs.id, [...earlyOn])) : [];
  const since90 = new Date(Date.now() - EARLY_COD_RULE.days * 86400_000);
  const meetRule = (await db.select({ id: schema.orgs.id, name: schema.orgs.businessName, n: sql<number>`count(*)::int` }).from(schema.shipments).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
    .where(and(eq(schema.shipments.bookingStatus, "confirmed"), gt(schema.shipments.createdAt, since90), sql`${schema.orgs.createdAt} <= ${since90}`))
    .groupBy(schema.orgs.id, schema.orgs.businessName).having(sql`count(*) >= ${EARLY_COD_RULE.perMonth * EARLY_COD_RULE.months}`)).filter((o) => !earlyOn.has(o.id));
  const inDays = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

  const stageOk = ["in_transit", "delivered", "courier_paid", "paid", "all"].includes(sp.stage ?? "");

  return (
    <>
      <div className="page-h"><div><h1>COD Remittance</h1><p className="small muted" style={{ margin: "4px 0 0" }}>
        COD is counted as <b>received</b> only when you upload the courier&apos;s COD file. Each customer is then due on the first Wednesday / Saturday from the upload day: upload on Tuesday or Wednesday → pay on Wednesday; Thursday to Saturday → Saturday (Early COD on its day). On that date press <b>Create payout</b>, transfer with the NEFT file, and enter the UTR.
      </p></div></div>

      <CodPeriodBar action="/admin/cod-remittance/" range={range} excel={x("all")} />
      <ol className="cj cj-4 mb16" aria-label="COD summary">
        {tiles.map((t) => (
          <li key={t.key} className={`cj-step cj-${t.state}${sp.stage === t.stage ? " cj-on" : ""}`}>
            <Link className="cj-link" href={sp.stage === t.stage ? `/admin/cod-remittance/?${rq.slice(1)}` : `/admin/cod-remittance/?stage=${t.stage}${rq}#cod-list`} aria-label={`${t.title}: see the orders`}>
              <span className="cj-n">{t.key}</span>
              <b className="cj-t">{t.title}</b>
              <span className="cj-v">{formatINR(t.paise)}</span>
              <span className="cj-o">{t.orders} order{t.orders === 1 ? "" : "s"}</span>
              <small className="cj-note">{t.note}</small>
              <span className="cj-view">{sp.stage === t.stage ? "Hide orders ▴" : "View orders ▾"}</span>
            </Link>
            <a className="cr-dl" href={t.excel}><Download size={12} /> Excel</a>
          </li>
        ))}
      </ol>
      {(stageOk || sp.org) && (() => {
        const stage = stageOk ? sp.stage! : "all";
        let ls = stage === "all" ? lines.filter((l) => l.bucket !== "paid") : pickLines(lines, stage, null);
        if (sp.org) ls = ls.filter((l) => l.orgId === sp.org);
        const who = sp.org ? (ls[0]?.client ?? byOrg.get(sp.org)?.name ?? "Customer") : null;
        const title = `${tiles.find((t) => t.stage === stage)?.title ?? "Open COD orders"}${who ? ` — ${who}` : " — all customers"}`;
        return <CodStageList lines={ls} title={title} admin excel={x(stage, sp.org)} closeHref={`/admin/cod-remittance/?${rq.slice(1)}`} orderHref={(l) => `/admin/shipments/${l.shipmentId}/`} />;
      })()}

      {problems === 0 ? <p className="cj-allok mb16"><CheckCircle2 size={18} aria-hidden /> Nothing to fix.</p> : (
        <section className="card mb16 cj-problems" aria-label="Problems to fix">
          <h2 className="b" style={{ fontSize: 16, margin: "0 0 8px" }}>Fix these ({problems})</h2>
          <ul>
            {noBank.map((b) => <li key={b.orgId}><span><b>{b.name}</b> has no COD bank account — their payout cannot be made.</span>{bankForm(b.orgId)}</li>)}
            {mismatch.length > 0 && <li><span><b>{mismatch.length} AWB(s)</b>: the courier paid a different amount than the order&apos;s COD. Not paid until you accept the amount.</span><a className="link-navy small" href="#check">Check</a></li>}
            {late.length > 0 && <li><span><b>{late.length} delivered order(s)</b> ({formatINR(late.reduce((t, l) => t + l.codPaise, 0))}) not received from the courier for over {lateDays} days — ask the courier, then upload its file.</span><a className="link-navy small" href={x("awaiting_courier")}>Excel</a></li>}
            {mailBad > 0 && <li><span><b>{mailBad} remittance email(s)</b> to customers failed. They retry automatically.</span><a className="link-navy small" href="/admin/settings/email/">Email logs</a></li>}
          </ul>
        </section>
      )}

      {/* 3 · Upload courier COD files */}
      <section className="card p0 mb16" id="upload">
        <div className="card-h"><h2 className="b" style={{ fontSize: 16, margin: 0 }}>Upload courier COD file</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Download the COD remittance file from Delhivery, Shipmozo, Velocity or any courier and upload it here. This is the only way COD is counted as received.</p></div>
        <div style={{ padding: 16 }}>
          <CodReceiptImport disabled={!remit} />
          {dlvPending.length > 0 && (
            <div className="note small mt12" style={{ padding: "8px 10px" }}>
              <b>Delhivery COD mails not uploaded yet ({dlvPending.length})</b> — download each file and upload it above:
              <div className="tbl-wrap" style={{ marginTop: 6 }}><table className="tbl"><thead><tr><th>Mail date</th><th>Remittance no.</th><th className="num">Amount</th><th>UTR</th><th>File</th></tr></thead>
                <tbody>{dlvPending.map((m) => <tr key={m.ref}><td className="tiny b">{m.day ?? "—"}</td><td className="mono tiny">{m.ref}</td><td className="num tiny b">{m.amountPaise != null ? formatINR(m.amountPaise) : "—"}</td><td className="mono tiny">{m.utr ?? "—"}</td>
                  <td className="tiny">{m.link ? <a className="link-navy" href={m.link} target="_blank" rel="noopener noreferrer">Download</a> : "open the mail"}</td></tr>)}</tbody></table></div>
            </div>
          )}
          {dlvPending.length === 0 && dlvMails.length > 0 && <p className="tiny muted" style={{ margin: "10px 0 0" }}>Delhivery COD mails: all {dlvMails.length} in the last 45 days have their file uploaded ✓</p>}
        </div>
        <h3 className="b small card-h" style={{ margin: 0, borderTop: "1px solid #e6ecf4" }}>Files uploaded</h3>
        {uploads.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No file uploaded yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Uploaded</th><th>Courier</th><th>File</th><th className="num">Rows</th><th className="num">File total</th><th className="num">Received for our orders</th><th>By</th></tr></thead>
            <tbody>{uploads.map(({ i, by }) => (
              <tr key={i.id}><td className="small">{d(i.createdAt)}<div className="tiny muted">{i.createdAt.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}</div></td>
                <td className="small b">{i.courier ? COURIER_LABEL[i.courier as CodCourier] ?? i.courier : "—"}</td>
                <td className="small" style={{ maxWidth: 260, overflowWrap: "anywhere" }}>{i.fileName ?? "pasted mail"}</td>
                <td className="num small">{i.fileRows ?? i.rows}</td>
                <td className="num small b">{i.fileTotalPaise != null ? formatINR(i.fileTotalPaise) : "—"}</td>
                <td className="num small"><b>{formatINR(i.totalPaise)}</b><div className="tiny muted">{i.matched} ok{i.flagged ? ` · ${i.flagged} to check` : ""}</div></td>
                <td className="small">{by ?? "—"}</td></tr>
            ))}</tbody></table></div>
        )}
        <div className="cu-total"><span>{Number(upTot?.n ?? 0)} file(s) uploaded</span><span>Files total <b>{formatINR(Number(upTot?.file ?? 0))}</b></span><span>Recorded for our orders <b>{formatINR(Number(upTot?.ours ?? 0))}</b></span>{Number(upTot?.old ?? 0) > 0 && <span className="tiny">{Number(upTot?.old)} older upload(s) have no file total.</span>}</div>
      </section>

      {/* 4 · Payout calendar */}
      <section className="card p0 mb16" id="calendar">
        <div className="card-h"><h2 className="b" style={{ fontSize: 16, margin: 0 }}>Payout calendar</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Received COD, by the date each customer is due. On the date the <b>Create payout</b> button appears; the payout then moves to &ldquo;Transfer and enter UTR&rdquo; below. Amounts are after the Online Store fee, Early COD fee + GST and negative-wallet dues.</p></div>
        {days.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>Nothing to pay yet. Upload a courier COD file — its orders appear here with their pay date.</p> : days.map(([day, rows]) => {
          const due = day <= today;
          const inN = daysBetween(today, day);
          const tot = rows.reduce((t, r) => t + r.netPaise, 0);
          return (
            <div key={day} className={`pc-day${due ? " pc-due" : ""}`}>
              <div className="pc-head">
                <div className="pc-date"><b>{dayLabel(day)}</b><span className="pc-chip">{due ? "Due today" : inN === 1 ? "Tomorrow" : `In ${inN} days`}</span></div>
                <div className="pc-sum">{rows.length} customer{rows.length === 1 ? "" : "s"} · {rows.reduce((t, r) => t + r.shipments.length, 0)} orders · to pay <b>{formatINR(tot)}</b></div>
              </div>
              <div className="pc-rows"><div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>Customer</th><th className="num">Orders</th><th className="num">COD</th><th className="num">Deductions</th><th className="num">To pay</th><th>Bank</th><th>Payout</th></tr></thead>
                <tbody>{rows.map((r) => {
                  const ded = r.storeFeePaise + r.earlyFeePaise + r.earlyGstPaise + r.duesPaise;
                  return (
                    <tr key={`${day}-${r.orgId}`}>
                      <td className="small b">{r.name}{r.early && <span className="chip c-pending" style={{ marginLeft: 6 }}>Early COD</span>}
                        <details><summary className="tiny link-navy" style={{ cursor: "pointer" }}>See orders</summary>
                          <ul className="tiny" style={{ margin: "4px 0 0", paddingLeft: 16 }}>{r.shipments.map((sh) => <li key={sh.shipmentId}>{sh.orderNumber} · <span className="mono">{sh.awb ?? "—"}</span> · {formatINR(sh.codPaise)}</li>)}</ul>
                        </details></td>
                      <td className="num small">{r.shipments.length}</td>
                      <td className="num small">{formatINR(r.grossPaise)}</td>
                      <td className="num small" title={[r.storeFeePaise ? `Store fee ${formatINR(r.storeFeePaise)}` : "", r.earlyFeePaise ? `Early COD ${formatINR(r.earlyFeePaise + r.earlyGstPaise)}` : "", r.duesPaise ? `Wallet dues ${formatINR(r.duesPaise)}` : ""].filter(Boolean).join(" · ")}>{ded ? `− ${formatINR(ded)}` : "—"}</td>
                      <td className="num small b">{formatINR(r.netPaise)}</td>
                      <td className="small">{r.bank ? <span className="tiny">{r.bank.holderName} ··{r.bank.last4}</span> : <span className="tiny t-debit b">No bank account</span>}</td>
                      <td>{due
                        ? (r.bank ? <AdminOpForm op="cod_run" submit="Create payout" disabled={!remit} confirmText={`Create ${r.name}'s payout of ${formatINR(r.netPaise)} for ${r.shipments.length} order(s)?`} fields={[{ name: "orgId", label: "", type: "hidden", value: r.orgId }]} /> : bankForm(r.orgId))
                        : <span className="pc-wait">on {dayLabel(day)}</span>}</td>
                    </tr>
                  );
                })}</tbody>
              </table></div></div>
            </div>
          );
        })}
      </section>

      {/* payouts created → transfer → UTR */}
      <section className="card p0 mb16" id="pay">
        <div className="card-h"><h2 className="b" style={{ fontSize: 16, margin: 0 }}>Transfer and enter UTR</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Payouts you created. Download the NEFT Excel, transfer from the bank, then enter each UTR (or upload the NEFT file back with UTRs). The customer gets the statement email.</p></div>
        <div style={{ padding: "0 16px 16px" }}><CodPayTable rows={payRows} canPay={remit} /></div>
      </section>

      <details className="card mb16 bill-recharge">
        <summary>COD by customer ({orgRows.length})</summary>
        {orgRows.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No open COD.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th className="num">In transit</th><th className="num">Delivered</th><th className="num">Received from courier</th><th>Orders</th></tr></thead>
            <tbody>{orgRows.map(([id, o]) => (
              <tr key={id}><td className="small b">{o.name}{activeEarly.has(id) && <span className="chip c-pending" style={{ marginLeft: 6 }}>Early COD</span>}</td>
                <td className="num">{o.inTransit ? formatINR(o.inTransit) : "—"}</td><td className="num">{o.delivered ? formatINR(o.delivered) : "—"}</td><td className="num">{o.received ? formatINR(o.received) : "—"}</td>
                <td style={{ whiteSpace: "nowrap" }}><Link className="link-navy small" href={`/admin/cod-remittance/?org=${id}${rq}#cod-list`}>View</Link> · <a className="link-navy small" href={x("all", id)}><Download size={12} /> Excel</a></td></tr>
            ))}</tbody></table></div>
        )}
      </details>

      <details className="card mb16 bill-recharge" id="check" open={mismatch.length > 0}>
        <summary>Differences to check{toCheck.length ? ` (${toCheck.length})` : ""}</summary>
        <div style={{ padding: "0 14px 14px" }}>
          {toCheck.length === 0 ? <p className="small muted">Nothing to check.</p> : (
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
          <p className="small muted" style={{ margin: "0 0 8px" }}>Cancel a payout not transferred yet: its orders go back to the calendar and any wallet dues taken are returned.</p>
          {payRows.length > 0 && <div className="tbl-wrap mb12"><table className="tbl"><tbody>{payRows.map((p) => <tr key={p.id}><td className="small">{p.client} · <span className="mono tiny">{p.ref}</span></td><td className="num small">{formatINR(p.netPaise)}</td><td><AdminOpForm op="remittance_cancel" submit="Cancel payout" disabled={!remit} confirmText={`Cancel ${p.client}'s payout of ${formatINR(p.netPaise)}? Its orders return to the calendar.`} fields={[{ name: "id", label: "", type: "hidden", value: p.id }]} /></td></tr>)}</tbody></table></div>}
          <p className="small t-debit b" style={{ margin: "0 0 8px" }}>Manual payout — pays delivered COD WITHOUT an uploaded courier file. Use only when the money is in the bank.</p>
          {pending.length === 0 ? <p className="small muted">Nothing waiting.</p> : (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th className="num">Orders</th><th className="num">COD</th><th>Create payout</th></tr></thead>
              <tbody>{pending.map((p) => (
                <tr key={p.orgId}><td className="small b">{p.name}</td><td className="num">{p.n}</td><td className="num">{formatINR(Number(p.cod))}</td>
                  <td><AdminOpForm op="remittance_create" submit="Schedule payout" disabled={!remit} confirmText={`Create a payout of ${p.n} orders for ${p.name} without the courier's COD file?`}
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
