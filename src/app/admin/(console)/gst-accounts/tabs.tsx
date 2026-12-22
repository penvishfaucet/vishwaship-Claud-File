import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { FinBars, FinChart } from "@/components/admin/FinCharts";
import { FinUpload } from "@/components/admin/FinUpload";
import { formatINR } from "@/lib/money";
import { ACCOUNTS, dueDates, istYmd, periodLabel, periodRange } from "@/lib/fin";
import { REQUIRED, TOPICS, approvals, liveState, type Topic } from "@/server/fin/approvals";
import { cards, charts, codControl } from "@/server/fin/dashboard";
import { TWOB_LABEL, bankReport, twoBReport } from "@/server/fin/imports";
import { historyPreview, invoiceList, pendingInvoices } from "@/server/fin/invoices";
import { balances, ledgerRows, partyBalances, partyNames, statement, syncLedger, walletControl } from "@/server/fin/ledger";
import { periodRow, type Check } from "@/server/fin/periods";
import { STEPS, figures, filings, itc180, type Figures } from "@/server/fin/returns";
import { feeRules } from "@/server/fin/store-fees";
import { SERVICE_KEYS, serviceConfigs } from "@/server/fin/tax";
import { getDb, schema } from "@/server/db/client";

/** Tabs of Admin → GST Accounts. Every figure links to the rows behind it. */
export type TabProps = { from: Date; to: Date; range: { from: string; to: string; label: string }; period: string; q?: string; sp: Record<string, string | undefined>; link: (o: Record<string, string | undefined>) => string; role: { write: boolean; review: boolean; approve: boolean; close: boolean; exports: boolean } };
const E = "/api/admin/gst-accounts", R = { textAlign: "right" as const }, H2 = { fontSize: 15, margin: "20px 0 8px" };
const F = formatINR;
export const d = (x: Date | null | undefined) => (x ? x.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—");
export const dt = (x: Date) => x.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const KIND: Record<string, string> = { invoice: "Tax invoice", credit_note: "Credit note", debit_note: "Debit note" };
const Card = ({ label, value, sub, href, hl }: { label: string; value: string; sub?: string; href?: string; hl?: boolean }) => { const b = <><span className="tiny muted">{label}</span><b>{value}</b>{sub && <span className="tiny">{sub}</span>}</>; return href ? <Link href={href} className={`card gst-card${hl ? " hl" : ""}`} style={{ textDecoration: "none", color: "inherit" }}>{b}</Link> : <div className={`card gst-card${hl ? " hl" : ""}`}>{b}</div>; };
const Empty = ({ children }: { children: React.ReactNode }) => <div className="card empty"><p className="muted small">{children}</p></div>;
type Cell = React.ReactNode;
/** Table; columns whose heading starts with ">" are amounts (right aligned). */
const Tbl = ({ head, rows }: { head: string[]; rows: Cell[][] }) => <div className="card p0 tbl-wrap"><table className="tbl"><thead><tr>{head.map((h, i) => <th key={i} style={h[0] === ">" ? R : undefined}>{h.replace(/^>/, "")}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k} className="small" style={head[k]?.[0] === ">" ? R : undefined}>{c}</td>)}</tr>)}</tbody></table></div>;
const Ok = ({ ok, text }: { ok: boolean; text: string }) => <span className={ok ? "t-credit" : "t-debit"}>{ok ? "✓" : "✕"} {text}</span>;

// ---------------- dashboard ----------------
export async function Overview({ from, to, range, link }: TabProps) {
  await syncLedger();
  const [c, g] = await Promise.all([cards(from, to), charts(from, to)]);
  const inv = (preset: string) => `?tab=invoices&preset=${preset}`, fg = `/admin/finance-gst/?preset=custom&from=${range.from}&to=${range.to}`, cust = `?tab=invoices&preset=custom&from=${range.from}&to=${range.to}`;
  const last = g.monthly.at(-1), before = g.monthly.at(-2), growth = last && before && before.revenue > 0 ? Math.round(((last.revenue - before.revenue) / before.revenue) * 100) : null;
  const blue = "#2a5fc1", orange = "#e8590c", mon = (p: string) => ({ label: periodLabel(p).slice(0, 3), full: periodLabel(p) });
  return (
    <>
      <section className="gst-cards mb12" aria-label="Sales">
        <Card label="Today · taxable sales" value={F(c.today.taxablePaise)} sub={`${c.today.invoices} invoices`} href={inv("custom") + `&from=${istYmd(new Date())}&to=${istYmd(new Date())}`} />
        <Card label="This month · taxable sales" value={F(c.month.taxablePaise)} sub={`GST ${F(c.month.gstPaise)}`} href={inv("this_month")} />
        <Card label="Last month · taxable sales" value={F(c.prev.taxablePaise)} sub={`GST ${F(c.prev.gstPaise)}`} href={inv("last_month")} />
        <Card label="This financial year · taxable sales" value={F(c.year.taxablePaise)} sub={`GST ${F(c.year.gstPaise)}`} href={inv("this_fy")} hl />
      </section>
      <h2 className="b" style={H2}>{range.label} · {d(from)} – {d(to)}</h2>
      <section className="gst-cards mb12" aria-label="Selected period">
        <Card label="Gross billed (with GST)" value={F(c.selected.grossPaise)} sub={`Credit notes −${F(c.selected.creditNotesPaise)}`} href={cust} />
        <Card label="Net sales (with GST, after notes)" value={F(c.selected.netPaise)} sub={`${c.selected.invoices} invoices issued`} href={cust} />
        <Card label="Output GST" value={F(c.selected.gstPaise)} sub={`CGST ${F(c.tax.cgstPaise)} · SGST ${F(c.tax.sgstPaise + c.tax.utgstPaise)} · IGST ${F(c.tax.igstPaise)}`} href={`${fg}&tab=outward`} />
        <Card label="Purchases (courier bills, before GST)" value={F(c.purchasesPaise)} href={`${fg}&tab=purchases`} />
        <Card label="Verified input tax credit" value={F(c.itcPaise)} sub="Marked eligible by the CA and matched with GSTR-2B" href="?tab=gstr2b" />
        <Card label="Net GST to pay (working)" value={F(c.netGstPaise)} sub="Output GST − verified credit" href="?tab=returns" hl />
      </section>
      <h2 className="b" style={H2}>Balances today</h2>
      <section className="gst-cards mb12" aria-label="Balances">
        <Card label="Unused customer wallet money (we owe)" value={F(c.walletPaise)} sub={c.walletDuesPaise ? `Customers owe ${F(c.walletDuesPaise)} (negative wallets)` : undefined} href="?tab=ledger&account=2100" />
        <Card label="Used by customers, not invoiced yet" value={F(c.uninvoicedPaise)} href="?tab=ledger&account=1100" />
        <Card label="COD held for customers (not our sales)" value={F(c.codPayablePaise)} sub={c.codUnknownPaise ? `Not identified ${F(c.codUnknownPaise)}` : undefined} href="?tab=cod" />
        <Card label="Payable to couriers and suppliers" value={F(c.supplierPaise)} href="?tab=ledger&account=2200" />
        <Card label="With payment gateways" value={F(c.gatewayPaise)} sub="Until settlements are matched in Bank" href="?tab=ledger&account=1010" />
        <Card label="Adjustments to review" value={F(c.reviewPaise)} href="?tab=ledger&account=2900" />
      </section>
      <div className="fin-charts">
        <FinChart title="Monthly revenue" note={`Before GST${growth != null ? ` · last month ${growth >= 0 ? "+" : ""}${growth}% on the month before` : ""}`} series={[{ key: "r", label: "Revenue", color: blue }]} data={g.monthly.map((m) => ({ ...mon(m.period), values: [m.revenue], href: `?tab=returns&period=${m.period}` }))} />
        <FinChart title="Revenue and courier cost" note="Before GST, from the books" series={[{ key: "r", label: "Revenue", color: blue }, { key: "c", label: "Courier and other costs", color: orange }]} data={g.monthly.map((m) => ({ ...mon(m.period), values: [m.revenue, m.courier + m.other] }))} />
        <FinChart title="Gross margin" note="Revenue − courier cost" series={[{ key: "m", label: "Gross margin", color: blue }]} data={g.monthly.map((m) => ({ ...mon(m.period), values: [m.margin] }))} />
        <FinChart title="Output GST" note="CGST + SGST + IGST" series={[{ key: "g", label: "GST", color: blue }]} data={g.monthly.map((m) => ({ ...mon(m.period), values: [m.gst] }))} />
        <FinChart title="Daily sales" note="Before GST, by document date" series={[{ key: "d", label: "Sales", color: blue }]} data={g.daily.map((x) => ({ label: x.day.slice(8), full: x.day, values: [x.amount], href: `?tab=invoices&preset=custom&from=${x.day}&to=${x.day}` }))} />
        <FinBars title="Sales by service" note="Before GST" data={Object.keys(g.monthly[0]?.service ?? {}).map((a) => ({ label: ACCOUNTS[a]?.name ?? a, value: g.monthly.reduce((t, m) => t + m.service[a as "4100"], 0), href: link({ tab: "ledger", account: a }) })).filter((x) => x.value).sort((a, b) => b.value - a.value)} />
        <FinBars title="Top customers" note="Before GST" data={g.customers.map((x) => ({ label: x.name ?? "—", value: x.amount, href: x.id ? `/admin/customers/${x.id}/` : undefined }))} />
      </div>
    </>
  );
}

// ---------------- invoices ----------------
export async function Invoices({ from, to, range, q, sp, role }: TabProps) {
  const db = await getDb();
  const [{ docs, drafts }, orgs, pending] = await Promise.all([invoiceList({ from, to, q, kind: sp.kind, source: sp.source }), db.select({ id: schema.orgs.id, n: schema.orgs.businessName }).from(schema.orgs).orderBy(schema.orgs.businessName), sp.pending && role.write ? pendingInvoices(range.from.slice(0, 7)) : null]);
  const opt = orgs.map((o) => [o.id, o.n] as [string, string]);
  return (
    <>
      {role.write && <details className="card mb12"><summary className="b small">Prepare an invoice</summary><p className="tiny muted">Makes a draft from charges that are not on any invoice. It gets a number only when it is issued, with today&apos;s rules.</p><AdminOpForm op="draft_create" endpoint={E} submit="Make draft" fields={[{ name: "orgId", label: "Customer", type: "select", options: opt }, { name: "from", label: "From", type: "date", value: range.from, required: true }, { name: "to", label: "To", type: "date", value: range.to, required: true }, { name: "note", label: "Note" }]} />
        <p className="small mt8"><Link className="link" href={`?tab=invoices&preset=custom&from=${range.from}&to=${range.to}&pending=1`}>Show customers with charges not invoiced in {periodLabel(range.from.slice(0, 7))}</Link></p></details>}
      {role.write && <details className="card mb12"><summary className="b small">Add an invoice made outside the platform</summary><p className="tiny muted">The original PDF is stored and shown as it is. It enters the sales register once, and the customer sees it after you press Publish. Needs the CA&apos;s approval for earlier months.</p>
        <FinUpload op="external_add" accept=".pdf" fileLabel="Original PDF" submit="Add document" fields={[{ name: "orgId", label: "Customer", type: "select", options: opt }, { name: "kind", label: "Type", type: "select", options: Object.entries(KIND) }, { name: "number", label: "Number", required: true }, { name: "docDate", label: "Date", type: "date", required: true }, { name: "from", label: "Period from", type: "date" }, { name: "to", label: "Period to", type: "date" }, { name: "taxable", label: "Taxable ₹", type: "number", step: "0.01", required: true }, { name: "cgst", label: "CGST ₹", type: "number", step: "0.01", value: 0 }, { name: "sgst", label: "SGST ₹", type: "number", step: "0.01", value: 0 }, { name: "igst", label: "IGST ₹", type: "number", step: "0.01", value: 0 }, { name: "gstin", label: "Customer GSTIN on it" }, { name: "pos", label: "Place of supply (State)" }, { name: "sac", label: "SAC" }, { name: "originalNumber", label: "Original invoice (for notes)" }, { name: "reason", label: "Reason / remark", wide: true }]} /></details>}
      {pending && <><h2 className="b" style={H2}>Not invoiced yet · {periodLabel(range.from.slice(0, 7))}</h2>{pending.length ? <Tbl head={["Customer", ">Charges", ">Taxable", ">GST"]} rows={pending.map((p) => [p.name, p.lines, F(p.taxablePaise), F(p.gstPaise)])} /> : <Empty>Every charge of this month is on an invoice.</Empty>}</>}
      {drafts.length > 0 && <><h2 className="b" style={H2}>Drafts</h2><Tbl head={["Customer", "Period", "Status", ">Lines", ">Taxable", ">GST", ""]} rows={drafts.map(({ d: x, customer }) => [customer, `${d(x.periodFrom)} – ${d(x.periodTo)}`, x.status, x.lines, F(x.taxablePaise), F(x.gstPaise), <div key="a" className="row wrap" style={{ gap: 6 }}><a className="btn btn-sm btn-outline" target="_blank" rel="noreferrer" href={`${E}?draft=${x.id}`}>Preview</a>{role.write && <><AdminOpForm op="draft_move" endpoint={E} fields={[]} extra={{ id: x.id, step: x.status === "draft" ? "approve" : "issue" }} submit={x.status === "draft" ? "Approve" : "Issue invoice"} confirmText={x.status === "draft" ? undefined : "Issue this tax invoice? An issued invoice cannot be changed or deleted."} /><AdminOpForm op="draft_move" endpoint={E} fields={[]} extra={{ id: x.id, step: "reject" }} submit="Reject" /></>}</div>])} /></>}
      <h2 className="b" style={H2}>Issued documents · {range.label}</h2>
      <nav className="gst-presets mb12">{[["", "All"], ...Object.entries(KIND)].map(([k, l]) => <Link key={k} href={`?tab=invoices&preset=custom&from=${range.from}&to=${range.to}${k ? `&kind=${k}` : ""}`} className={`chip${(sp.kind ?? "") === k ? " on" : ""}`}>{l}</Link>)}</nav>
      {!docs.length ? <Empty>No documents in this period.</Empty> : <Tbl head={["Date", "Number", "Type", "Customer", "GSTIN", ">Taxable", ">GST", ">Total", "Status", ""]} rows={docs.map(({ d: x, customer }) => [d(x.docDate), <Link key="n" className="link mono" href={`/admin/billing-documents/${x.id}/`}>{x.number}</Link>, KIND[x.kind], customer ?? x.recipientName, <span key="g" className="mono">{x.recipientGstin ?? "Unregistered"}</span>, F(x.taxablePaise), F(x.gstPaise), <b key="t">{F(x.totalPaise)}</b>, x.source === "external" ? (x.publishedAt ? "Uploaded, published" : "Uploaded, not published") : x.irn ? "Issued, IRN saved" : "Issued",
        <div key="a" className="row wrap" style={{ gap: 6 }}><a className="btn btn-sm btn-outline" target="_blank" rel="noreferrer" href={`/api/admin/billing-documents/${x.id}/pdf`}>PDF</a>{role.write && x.source === "external" && !x.publishedAt && <AdminOpForm op="external_publish" endpoint={E} fields={[]} extra={{ id: x.id }} submit="Publish" confirmText="Show this document to the customer?" />}{role.write && x.source !== "external" && x.kind === "invoice" && <AdminOpForm op="email" endpoint={E} fields={[]} extra={{ id: x.id }} submit="Email" confirmText={`Email ${x.number} to the customer?`} />}
          {role.write && x.recipientGstin && !x.irn && <details><summary className="tiny">Save IRN</summary><AdminOpForm op="irn" endpoint={E} extra={{ id: x.id }} submit="Save" fields={[{ name: "irn", label: "IRN (64 characters)", required: true }, { name: "ackNo", label: "Ack number", required: true }, { name: "ackAt", label: "Ack date", type: "date", required: true }, { name: "qr", label: "Signed QR text", type: "textarea" }]} /></details>}</div>])} />}
      <p className="tiny muted mt8">Credit and debit notes: <Link className="link" href="/admin/billing-documents/">Invoices &amp; Notes</Link>. Issued documents are never edited or deleted. An IRN is only recorded from the government portal&apos;s reply; the platform is not connected to it.</p>
    </>
  );
}

// ---------------- tax setup ----------------
export async function Tax({ role }: TabProps) {
  const all = await serviceConfigs(), today = istYmd(new Date());
  return (
    <>
      <p className="small muted">Every service has its own SAC, rate and rule from a date. A change is a new row, so old invoices keep the rate they were issued with. A new row is used only after the CA approves it.</p>
      <Tbl head={["Service", "SAC", ">GST %", "Price", "Taxability", "Tax paid by", "Place of supply", "From", "Reference", "CA", ""]} rows={all.map((c) => [<><b>{c.name}</b><div className="tiny muted">{c.service}</div></>, <span key="s" className="mono">{c.sac}</span>, c.rateBps / 100, c.priceBasis === "inclusive" ? "GST included" : "GST extra", c.taxability, c.mechanism === "reverse" ? "Customer (RCM)" : "Vishwaship", c.posRule === "transport_goods" ? "Transport of goods, s.12(8)" : "Customer's location, s.12(2)", `${c.effectiveFrom}${c.effectiveFrom > today ? " (later)" : ""}`, c.notificationRef ?? "—", <span key="ca" className={c.caStatus === "approved" ? "t-credit" : c.caStatus === "rejected" ? "t-debit" : undefined}>{c.caStatus}{c.caBy ? ` · ${c.caBy}` : ""}</span>,
        role.approve && c.caStatus === "pending" ? <AdminOpForm key="f" op="config_decide" endpoint={E} extra={{ id: c.id }} submit="Save" fields={[{ name: "decision", label: "Decision", type: "select", options: [["approved", "Approve"], ["rejected", "Reject"]] }, { name: "caName", label: "CA name", required: true }]} /> : null])} />
      {role.write && <section className="card mt16"><h2 className="b" style={{ ...H2, marginTop: 0 }}>New rule from a date</h2><AdminOpForm op="config_add" endpoint={E} submit="Save for CA approval" fields={[{ name: "service", label: "Service", type: "select", options: SERVICE_KEYS.map((k) => [k, k.replace("_", " ")]) }, { name: "name", label: "Name on invoice", required: true }, { name: "sac", label: "SAC", required: true, placeholder: "996812" }, { name: "ratePct", label: "GST %", type: "number", step: "0.01", required: true }, { name: "priceBasis", label: "Price", type: "select", options: [["exclusive", "GST extra"], ["inclusive", "GST included"]] }, { name: "taxability", label: "Taxability", type: "select", options: [["taxable", "Taxable"], ["nil", "Nil rated"], ["exempt", "Exempt"], ["non_gst", "Non-GST"]] }, { name: "mechanism", label: "Tax paid by", type: "select", options: [["forward", "Vishwaship"], ["reverse", "Customer (RCM)"]] }, { name: "effectiveFrom", label: "From date", type: "date", required: true }, { name: "notificationRef", label: "Notification / reference", wide: true, required: true }, { name: "note", label: "Note", wide: true }]} /></section>}
    </>
  );
}

// ---------------- ledger ----------------
export async function Ledger({ from, to, range, sp, link, role }: TabProps) {
  await syncLedger();
  const acc = sp.account && ACCOUNTS[sp.account] ? sp.account : undefined;
  if (acc) {
    const [rows, parties, name] = await Promise.all([ledgerRows({ account: acc, party: sp.party, from, to, limit: 1000 }), partyBalances(acc, to), partyNames()]);
    return (
      <>
        <p className="small"><Link className="link" href={link({ account: undefined, party: undefined })}>← All accounts</Link> · <b>{acc} {ACCOUNTS[acc].name}</b>{sp.party ? ` · ${name(sp.party)}` : ""}</p>
        {!sp.party && parties.some((p) => p.party) && <><h2 className="b" style={H2}>By party on {d(to)}</h2><Tbl head={["Party", ">Debit", ">Credit"]} rows={parties.slice(0, 200).map((p) => [<Link key="p" className="link" href={link({ account: acc, party: p.party ?? undefined })}>{p.name}</Link>, p.balancePaise > 0 ? F(p.balancePaise) : "", p.balancePaise < 0 ? F(-p.balancePaise) : ""])} /></>}
        <h2 className="b" style={H2}>Entries</h2>
        <Tbl head={["Date", "Particulars", "Party", ">Debit", ">Credit", ">Balance"]} rows={[["", "Opening balance", "", "", "", F(rows.openingPaise)], ...rows.rows.map((r) => [d(r.date), r.memo, name(r.party), r.debitPaise ? F(r.debitPaise) : "", r.creditPaise ? F(r.creditPaise) : "", F(r.balancePaise)])]} />
      </>
    );
  }
  const [tb, per, w] = await Promise.all([balances(to), balances(to, from), walletControl()]), pl = statement(per), bs = statement(tb);
  return (
    <>
      <section className="gst-cards mb12"><Card label={`Income before GST · ${range.label}`} value={F(pl.incomePaise)} /><Card label="Expenses" value={F(pl.expensePaise)} /><Card label="Profit (working)" value={F(pl.profitPaise)} sub="Before salaries, depreciation and CA adjustments" hl />
        <Card label={`Assets on ${d(to)}`} value={F(bs.assetsPaise)} /><Card label="Liabilities" value={F(bs.liabilitiesPaise)} /><Card label="Checks" value={bs.balanced ? "Balanced" : "Not balanced"} sub={w.walletsPaise === w.booksPaise ? "Wallets = books" : `Wallets ${F(w.walletsPaise)}, books ${F(w.booksPaise)}`} /></section>
      <h2 className="b" style={H2}>Trial balance on {d(to)}</h2>
      {tb.length ? <Tbl head={["Account", "Type", ">Debit", ">Credit"]} rows={[...tb.map((x) => [<Link key="a" className="link" href={link({ account: x.account })}>{x.account} {x.name}</Link>, x.type, x.balancePaise > 0 ? F(x.balancePaise) : "", x.balancePaise < 0 ? F(-x.balancePaise) : ""]), [<b key="t">Total</b>, "", <b key="d">{F(tb.reduce((t, x) => t + Math.max(0, x.balancePaise), 0))}</b>, <b key="c">{F(tb.reduce((t, x) => t + Math.max(0, -x.balancePaise), 0))}</b>]]} /> : <Empty>No entries yet.</Empty>}
      <p className="tiny muted mt8">Written automatically from wallets, invoices, courier bills, COD and matched bank rows. Entries are never changed; a correction is a new entry. The CA adds capital, opening balances, salaries, loans and cash. Full P&amp;L and balance sheet: Downloads.</p>
      {role.review && <AdminOpForm op="ledger_sync" endpoint={E} fields={[]} submit="Update the books now" />}
    </>
  );
}

// ---------------- bank ----------------
const MATCH: Record<string, string> = { recharge: "Recharge", courier_cod: "COD from courier", cod_payout: "COD payout", supplier_payment: "Supplier payment", settlement: "Gateway settlement" };
export async function Bank({ from, to, sp, link, role }: TabProps) {
  const r = await bankReport(from, to), show = sp.status ?? "open", OPEN = ["unmatched", "suggested", "duplicate"];
  const lines = r.lines.filter((l) => show === "all" || (show === "open" ? OPEN.includes(l.status) : l.status === show));
  return (
    <>
      {role.write && <section className="card mb12"><h2 className="b" style={{ ...H2, marginTop: 0 }}>Import a bank statement</h2><FinUpload op="bank" accept=".csv,.xlsx" fileLabel="Statement (Excel .xlsx or CSV)" submit="Import and match" fields={[{ name: "account", label: "Bank account (a name, e.g. HDFC current)", required: true }]} /><p className="tiny muted mt8">Rows are matched by UTR and amount with recharges, COD from couriers, COD payouts and supplier payments. The same file or row is never counted twice.</p></section>}
      <section className="gst-cards mb12"><Card label="Money in" value={F(r.inPaise)} /><Card label="Money out" value={F(r.outPaise)} /><Card label="To check" value={String(r.lines.filter((l) => OPEN.includes(l.status)).length)} sub={`${r.missing.length} of our records are not on the statement`} hl /></section>
      <nav className="gst-presets mb12">{[["open", "To check"], ["matched", "Matched"], ["ignored", "Ignored"], ["all", "All"]].map(([k, l]) => <Link key={k} className={`chip${show === k ? " on" : ""}`} href={link({ status: k })}>{l}</Link>)}</nav>
      {!lines.length ? <Empty>{r.lines.length ? "Nothing here." : "No bank rows in this period. Import a statement."}</Empty> : <Tbl head={["Date", "Narration", "Reference", ">In", ">Out", "Status", "Matched with", ""]} rows={lines.map((l) => [d(l.txnDate), l.narration, l.reference ?? "—", l.amountPaise > 0 ? F(l.amountPaise) : "", l.amountPaise < 0 ? F(-l.amountPaise) : "", l.status, <>{l.matchType ? MATCH[l.matchType] : ""}<div className="tiny muted">{l.note}{l.differencePaise ? ` · difference ${F(l.differencePaise)}` : ""}</div></>,
        !role.write ? null : l.status === "matched" || l.status === "ignored" ? <AdminOpForm key="r" op="bank_resolve" endpoint={E} extra={{ id: l.id, action: "reopen" }} fields={[]} submit="Reopen" /> : <details key="x"><summary className="small link">Decide</summary>
          {l.status === "suggested" && <AdminOpForm op="bank_resolve" endpoint={E} extra={{ id: l.id, action: "accept" }} submit="Accept match" fields={[{ name: "note", label: "Why the amount differs", required: true }]} />}
          {l.amountPaise > 0 && <AdminOpForm op="bank_resolve" endpoint={E} extra={{ id: l.id, action: "settlement" }} submit="Gateway settlement" fields={[{ name: "gross", label: "Gross amount customers paid ₹", type: "number", step: "0.01", required: true }]} />}
          <AdminOpForm op="bank_resolve" endpoint={E} extra={{ id: l.id, action: "ignore" }} submit="Not for this system" fields={[{ name: "note", label: "What it is", required: true }]} /></details>])} />}
      <h2 className="b" style={H2}>Recorded here, not on the bank statement</h2>
      {r.missing.length ? <Tbl head={["Date", "What", "UTR / reference", ">Amount", "Problem"]} rows={r.missing.slice(0, 200).map((m) => [d(m.date), m.label, m.ref || "—", F(m.amount), m.problem])} /> : <Empty>Nothing missing.</Empty>}
      {role.review && <div className="mt8"><AdminOpForm op="bank_match" endpoint={E} fields={[]} submit="Match again" /></div>}
    </>
  );
}

// ---------------- COD ----------------
export async function Cod({ from, to }: TabProps) {
  await syncLedger();
  const c = await codControl(from, to), sum = (k: "openingPaise" | "receivedPaise" | "remittedPaise" | "feesPaise" | "duesPaise" | "correctionsPaise" | "closingPaise") => c.control.reduce((t, x) => t + x[k], 0);
  return (
    <>
      <p className="note small mb12">COD is the customers&apos; money. It is a liability here, never sales, and has no GST. Opening + received − paid out − taken from payout ± corrections = closing.</p>
      <section className="gst-cards mb12"><Card label="Opening" value={F(sum("openingPaise"))} /><Card label="Received from couriers" value={F(sum("receivedPaise"))} /><Card label="Paid to customers" value={F(sum("remittedPaise"))} /><Card label="Fees taken from payouts" value={F(sum("feesPaise"))} sub="Store fee, Early COD fee" /><Card label="Wallet dues taken from payouts" value={F(sum("duesPaise"))} /><Card label="Still to pay" value={F(sum("closingPaise"))} hl /></section>
      {c.control.length ? <Tbl head={["Customer", ">Opening", ">Received", ">Paid out", ">Fees", ">Dues", ">Corrections", ">Closing"]} rows={c.control.map((x) => [x.name, F(x.openingPaise), F(x.receivedPaise), F(x.remittedPaise), F(x.feesPaise), F(x.duesPaise), F(x.correctionsPaise), <b key="c" className={x.closingPaise < 0 ? "t-debit" : undefined}>{F(x.closingPaise)}</b>])} /> : <Empty>No COD movement yet.</Empty>}
      <p className="tiny muted mt8">A minus closing = paid before the courier paid us (Early COD), or the courier&apos;s receipt is not entered.</p>
      <h2 className="b" style={H2}>Courier amounts to check</h2>{c.problems.length ? <Tbl head={["AWB", "Date", "UTR", ">Amount", "Problem"]} rows={c.problems.map((x) => [x.awb, d(x.remittedOn), x.utr ?? "—", F(x.amountPaise), x.status.replace("_", " ")])} /> : <Empty>None.</Empty>}
      <h2 className="b" style={H2}>Received, not in any payout yet</h2>{c.waiting.length ? <Tbl head={["AWB", "Customer", "Received", ">Amount"]} rows={c.waiting.map((x) => [x.awb, x.name, d(x.on), F(x.amount)])} /> : <Empty>None.</Empty>}
      <h2 className="b" style={H2}>In two payouts, or paid without a proper UTR</h2>{c.twice.length + c.badUtr.length ? <Tbl head={["What", "Reference", "Problem"]} rows={[...c.twice.map((x) => [`AWB ${x.awb}`, "", `In ${x.n} payouts`]), ...c.badUtr.map((x) => [`${x.name} ${F(x.net)}`, x.ref || "—", "No or wrong UTR"])]} /> : <Empty>None.</Empty>}
    </>
  );
}

// ---------------- GSTR-2B ----------------
export async function TwoB({ period, role }: TabProps) {
  const [r, late] = await Promise.all([twoBReport(period), itc180()]), n = (s: string) => r.rows.filter((x) => x.status === s).length;
  return (
    <>
      {role.review && <section className="card mb12"><h2 className="b" style={{ ...H2, marginTop: 0 }}>Upload GSTR-2B of {periodLabel(period)}</h2><FinUpload op="twob" accept=".xlsx,.json,.csv" fileLabel="Excel or JSON from the GST portal" submit="Upload and match" fields={[{ name: "period", label: "", type: "hidden", value: period }]} /><p className="tiny muted mt8">Download it yourself from gst.gov.in. Vishwaship never asks for the portal password.</p></section>}
      {!r.imported ? <Empty>No GSTR-2B uploaded for {periodLabel(period)}. Nothing is marked matched without it.</Empty> : <>
        <section className="gst-cards mb12"><Card label="Matched" value={String(n("matched"))} /><Card label="To check" value={String(r.rows.length - n("matched"))} hl /><Card label="Our bills the supplier has not reported" value={String(r.missing.length)} /></section>
        <Tbl head={["Supplier", "GSTIN", "Number", "Date", ">Taxable", ">GST", "ITC on portal", "Result"]} rows={r.rows.sort((a, b) => Number(a.status === "matched") - Number(b.status === "matched")).map((x) => [x.supplierName ?? "—", <span key="g" className="mono">{x.supplierGstin}</span>, x.number, x.docDate ?? "—", F(x.taxablePaise), F(x.cgstPaise + x.sgstPaise + x.igstPaise), x.itcAvailable == null ? "—" : x.itcAvailable ? "Available" : "Not available", <><Ok ok={x.status === "matched"} text={TWOB_LABEL[x.status] ?? x.status} />{x.note && <div className="tiny muted">{x.note}</div>}</>])} />
        {r.missing.length > 0 && <><h2 className="b" style={H2}>In our books, not in GSTR-2B: ask the supplier</h2><Tbl head={["Supplier", "Number", "Date", ">Taxable", ">GST"]} rows={r.missing.map((b) => [b.supplierName, b.number, d(b.docDate), F(b.taxablePaise), F(b.cgstPaise + b.sgstPaise + b.utgstPaise + b.igstPaise)])} /></>}</>}
      {late.length > 0 && <><h2 className="b" style={H2}>Not paid for 180 days: credit may have to be reversed</h2><Tbl head={["Supplier", "Number", "Date", ">Unpaid"]} rows={late.map((b) => [b.supplierName, b.number, d(b.docDate), F(b.outstandingPaise)])} /></>}
      <p className="tiny muted mt8">Only the CA marks a bill as eligible for credit: <Link className="link" href="/admin/finance-gst/?tab=purchases">Courier purchases</Link>.</p>
      {role.review && r.imported && <AdminOpForm op="twob_match" endpoint={E} fields={[]} extra={{ period }} submit="Match again" />}
    </>
  );
}

// ---------------- returns ----------------
const STEP: Record<string, string> = { draft: "Draft", verified: "Verified", ca_approved: "CA approved", exported: "Exported", filed: "Filed", reconciled: "Reconciled" };
export async function Returns({ period, role }: TabProps) {
  const [f, list, a] = await Promise.all([figures(period), filings(period), approvals()]), due = dueDates(period);
  const end = istYmd(periodRange(period).to), itc = f.itcEligible;
  const line = (label: string, x: { cgstPaise: number; sgstPaise: number; igstPaise: number }) => [label, F(x.cgstPaise), F(x.sgstPaise), F(x.igstPaise), F(x.cgstPaise + x.sgstPaise + x.igstPaise)];
  return (
    <>
      <p className="note small mb12">Vishwaship prepares the figures. The return is filed by you or your CA on gst.gov.in; then the ARN and the acknowledgement are saved here.</p>
      <Tbl head={[`${periodLabel(period)}`, ">CGST", ">SGST", ">IGST", ">Total"]} rows={[line("Output GST (sales, notes, advances)", f), line("Credit approved by the CA and matched with GSTR-2B", itc), line("To pay (working)", { cgstPaise: f.cgstPaise - itc.cgstPaise, sgstPaise: f.sgstPaise - itc.sgstPaise, igstPaise: f.igstPaise - itc.igstPaise })]} />
      <p className="tiny muted mt8">{f.documents} documents, taxable {F(f.taxablePaise)}{f.advanceTaxPaise ? `, GST on advances ${F(f.advanceTaxPaise)}` : ""}. GST {F(f.itcReviewPaise)} on courier bills still waits for the CA&apos;s decision or GSTR-2B. The order of using credit (section 49) is worked out on the portal.</p>
      {role.exports && <p><a className="btn btn-sm btn-outline" href={`/api/admin/gst?export=gstr&from=${period}-01&to=${end}`}>Download GSTR-1 + 3B workbook</a></p>}
      {list.map((x) => { const i = STEPS.indexOf(x.status as "draft"), next = STEPS[i + 1], old = x.figures as Figures | null, changed = !!old && (old.taxablePaise !== f.taxablePaise || old.cgstPaise !== f.cgstPaise || old.igstPaise !== f.igstPaise); return (
        <section key={x.returnType} className="card mt16"><h2 className="b" style={{ ...H2, marginTop: 0 }}>{x.returnType} · due {due[x.returnType as "GSTR-1"]}</h2>
          <ol className="fin-steps">{STEPS.map((s, k) => <li key={s} className={k <= i ? "on" : ""}>{STEP[s]}</li>)}</ol>
          {changed && <p className="small t-debit">{x.status === "filed" || x.status === "reconciled" ? "The figures here are different from those filed. The CA must correct it in a later return." : "The figures changed after they were verified: verify again."}</p>}
          {x.arn && <p className="small">ARN <b className="mono">{x.arn}</b>, filed {x.filedOn} · <a className="link" target="_blank" rel="noreferrer" href={`${E}?evidence=${x.id}`}>Acknowledgement</a></p>}
          {role.review && next === "filed" && <FinUpload op="filing" accept=".pdf,.png,.jpg,.jpeg" fileLabel="Filing acknowledgement" submit="Save as filed" fields={[{ name: "type", label: "", type: "hidden", value: x.returnType }, { name: "period", label: "", type: "hidden", value: period }, { name: "step", label: "", type: "hidden", value: "filed" }, { name: "arn", label: "ARN", required: true }, { name: "filedOn", label: "Filing date", type: "date", required: true }]} />}
          {next && next !== "filed" && (next === "ca_approved" ? role.approve : role.review) && <AdminOpForm op="filing" endpoint={E} extra={{ type: x.returnType, period, step: next }} submit={`Mark ${STEP[next]}`} fields={[{ name: "note", label: next === "reconciled" ? "Checked against (cash / credit ledger, GSTR-2B)" : "Note", wide: true }]} />}
          {role.review && i > 0 && i < 4 && <div className="mt8"><AdminOpForm op="filing" endpoint={E} extra={{ type: x.returnType, period, step: "reopen" }} fields={[]} submit="Back to draft" /></div>}
        </section>); })}
      {a.wallet_advance?.choice === "advance" && a.wallet_advance.decision === "approved" && role.write && <section className="card mt16"><h2 className="b" style={{ ...H2, marginTop: 0 }}>GST on advances (GSTR-1 tables 11A and 11B)</h2><p className="small muted">Receipt vouchers for recharges still unused at the end of the month, and adjustments for older advances used by this month&apos;s invoices.</p><AdminOpForm op="vouchers" endpoint={E} fields={[]} extra={{ period }} submit={`Make vouchers of ${periodLabel(period)}`} confirmText="Vouchers get numbers and cannot be deleted. Are this month's invoices issued?" /></section>}
      {a.eco?.choice === "applicable" && a.eco.decision === "approved" && <p className="note small mt16">The CA decided that e-commerce operator rules apply. GSTR-8 / section 9(5) figures are not made by the platform yet: prepare them with the CA from the store orders report.</p>}
    </>
  );
}

// ---------------- closing ----------------
export async function Closing({ period, role }: TabProps) {
  const p = await periodRow(period), checks = p.checks as Check[];
  return (
    <>
      <section className="card mb12"><ol className="fin-steps">{["open", "reviewed", "approved", "locked"].map((s, i, a) => <li key={s} className={i <= a.indexOf(p.status) ? "on" : ""}>{{ open: "Open", reviewed: "Reviewed", approved: "CA approved", locked: "Closed" }[s]}</li>)}</ol>
        <p className="small muted">After closing, no document can be dated in {periodLabel(period)}. Corrections are credit / debit notes in a later month.</p>
        <div className="row wrap" style={{ gap: 8 }}>{role.review && p.status !== "locked" && <AdminOpForm op="checks" endpoint={E} fields={[]} extra={{ period }} submit="Run the checks" />}
          {role.review && p.status === "open" && <AdminOpForm op="period_move" endpoint={E} extra={{ period, step: "review" }} submit="Mark reviewed" fields={[{ name: "note", label: "Note" }]} />}
          {role.approve && p.status === "reviewed" && <AdminOpForm op="period_move" endpoint={E} extra={{ period, step: "approve" }} submit="CA approves" fields={[{ name: "note", label: "Note" }]} />}
          {role.close && p.status === "approved" && <AdminOpForm op="period_move" endpoint={E} extra={{ period, step: "lock" }} submit="Close the month" fields={[]} confirmText={`Close ${periodLabel(period)}? It cannot be opened again.`} />}</div></section>
      {checks.length ? <><Tbl head={["Check", "Result", "Detail"]} rows={checks.map((c) => [c.href ? <Link key="l" className="link" href={c.href}>{c.label}</Link> : c.label, <Ok key="o" ok={c.ok} text={c.ok ? "Fine" : c.blocking ? "Must be solved" : "Please look"} />, c.detail])} /><p className="tiny muted mt8">Checked {p.checkedAt ? dt(p.checkedAt) : ""}</p></> : <Empty>The checks of {periodLabel(period)} have not run yet.</Empty>}
    </>
  );
}

// ---------------- approvals ----------------
const CHOICE: Record<string, string> = { advance: "Advance for services", deposit: "Refundable deposit", not_applicable: "Does not apply", applicable: "Applies", billing_address: "Customer's address", handover: "Place where goods are handed over", month_end: "Last day of the billed month", issue_date: "Day it is made" };
export async function Approvals({ role }: TabProps) {
  const db = await getDb();
  const [a, live, log] = await Promise.all([approvals(), liveState(), db.select().from(schema.caApprovals).orderBy(desc(schema.caApprovals.createdAt)).limit(50)]);
  return (
    <>
      <p className="note small mb12">These are your chartered accountant&apos;s decisions. Record one only when you have it in writing. The questions with official sources are in the CA configuration document (docs/gst-finance).</p>
      {(Object.keys(TOPICS) as Topic[]).map((k) => { const t = TOPICS[k], x = a[k], ok = x?.decision === "approved"; return (
        <section key={k} className="card mb12"><h2 className="b" style={{ ...H2, marginTop: 0 }}>{t.title} {REQUIRED.includes(k) ? <span className="chip">needed</span> : null}</h2><p className="small muted">{t.ask}</p>
          <p className="small">{x ? <><Ok ok={ok} text={ok ? `Approved${x.choice ? `: ${CHOICE[x.choice] ?? x.choice}` : ""}` : "Rejected"} /> · {x.caName}{x.caMembership ? ` (${x.caMembership})` : ""} · {x.reference} · {d(x.createdAt)}{x.evidenceKey && <> · <a className="link" target="_blank" rel="noreferrer" href={`${E}?evidence=${x.id}`}>Paper</a></>}</> : "Not decided yet"}</p>
          {role.approve && <details><summary className="small link">Record a decision</summary><FinUpload op="approval" accept=".pdf,.png,.jpg,.jpeg" fileRequired={false} fileLabel="CA's letter / email (PDF or photo)" submit="Save decision" confirmText="Is this really the CA's written decision?" fields={[{ name: "topic", label: "", type: "hidden", value: k }, { name: "decision", label: "Decision", type: "select", options: [["approved", "Approved"], ["rejected", "Rejected"]] }, ...(t.choices ? [{ name: "choice", label: "Treatment", type: "select" as const, options: t.choices.map((c) => [c, CHOICE[c]] as [string, string]) }] : []), { name: "caName", label: "CA name", required: true }, { name: "caMembership", label: "Membership no." }, { name: "reference", label: "Reference (letter / email date)", required: true, wide: true }, { name: "note", label: "Note", wide: true }]} /></details>}
        </section>); })}
      <section className="card mb12"><h2 className="b" style={{ ...H2, marginTop: 0 }}>Automatic GST billing: {live.on ? "ON" : "OFF"}</h2><p className="small muted">When on, monthly invoices are made and sent by themselves on the 1st. {live.ready ? "" : `Waiting for: ${live.missing.map((m) => TOPICS[m].title).join("; ")}.`}</p>
        {role.close && (live.ready || live.on) && <AdminOpForm op="live" endpoint={E} fields={[]} extra={{ on: live.on ? "no" : "yes" }} submit={live.on ? "Switch off" : "Switch on"} confirmText={live.on ? "Stop automatic invoices?" : "Start automatic tax invoices for all customers?"} />}</section>
      {log.length > 0 && <><h2 className="b" style={H2}>All decisions</h2><Tbl head={["Date", "Topic", "Decision", "CA", "Reference", "Entered by"]} rows={log.map((x) => [dt(x.createdAt), TOPICS[x.topic as Topic]?.title ?? x.topic, `${x.decision}${x.choice ? `: ${CHOICE[x.choice] ?? x.choice}` : ""}`, x.caName, x.reference, x.recordedRole])} /></>}
    </>
  );
}

// ---------------- earlier months ----------------
export async function History({ period }: TabProps) {
  const h = await historyPreview(period);
  return (
    <>
      <p className="note small mb12">Only a check: nothing is changed, and no old-dated invoice is made. The CA decides what to do with each point; then use &quot;Add an invoice made outside the platform&quot; or a note in the current month.</p>
      <section className="gst-cards mb12"><Card label="Documents" value={String(h.documents)} href={`?tab=invoices&preset=custom&from=${period}-01&to=${istYmd(periodRange(period).to)}`} /><Card label="Taxable, after notes" value={F(h.taxablePaise)} sub={`GST ${F(h.gstPaise)}`} /><Card label="GSTR-1" value={h.filed ? "Filed" : "No ARN here"} sub={h.filed ?? "If it was filed earlier, save its ARN under GST Returns"} /></section>
      {h.issues.length ? <Tbl head={["What to look at", ">Count", "Examples"]} rows={h.issues.map((x) => [x.what, x.count, x.detail])} /> : <Empty>No problem found in {periodLabel(period)}.</Empty>}
      {h.pending.length > 0 && <><h2 className="b" style={H2}>Charges without a tax invoice</h2><Tbl head={["Customer", ">Charges", ">Taxable", ">GST"]} rows={h.pending.map((x) => [x.name, x.lines, F(x.taxablePaise), F(x.gstPaise)])} /></>}
    </>
  );
}

// ---------------- customer GSTINs ----------------
export async function Customers({ role }: TabProps) {
  const db = await getDb(), G = schema.orgGstRegistrations;
  const rows = await db.select({ g: G, n: schema.orgs.businessName }).from(G).innerJoin(schema.orgs, eq(schema.orgs.id, G.orgId)).orderBy(desc(G.updatedAt)).limit(500);
  return (
    <>
      <p className="small muted">A right check digit does not prove that a GSTIN is real. Look it up on gst.gov.in (Search Taxpayer), compare the legal name and status, then mark it here.</p>
      {rows.length ? <Tbl head={["Customer", "GSTIN", "Legal name", "Default", "Checked", ""]} rows={rows.map(({ g, n }) => [n, <span key="g" className="mono">{g.gstin}</span>, g.legalName, g.isDefault ? "Yes" : "", <>{g.status}{g.verifiedAt ? <div className="tiny muted">{g.businessStatus} · {d(g.verifiedAt)} · {g.verifyNote}</div> : null}</>, role.write ? <details key="d"><summary className="small link">Mark</summary><AdminOpForm op="reg_verify" endpoint={E} extra={{ id: g.id }} submit="Save" fields={[{ name: "status", label: "Result", type: "select", options: [["verified", "Name and status match"], ["invalid", "Wrong or cancelled"]] }, { name: "businessStatus", label: "Status on portal", value: "Active", required: true }, { name: "note", label: "Note", required: true }]} /></details> : null])} /> : <Empty>No GSTINs saved yet. They appear when customers open GST &amp; Billing or save one.</Empty>}
    </>
  );
}

// ---------------- store fee ----------------
export async function Fees({ role }: TabProps) {
  const [f, std] = await Promise.all([feeRules(), import("@/server/store/fee").then((m) => m.feeRates())]);
  return (
    <>
      <p className="small muted">Standard fee <b>{std.feeBps / 100}% + GST</b> of each delivered Online Store order. Nothing on cancelled, returned or undelivered orders. A customer&apos;s own rate wins over the plan&apos;s, and the plan&apos;s over the standard. The rate on the order date counts.</p>
      {f.rules.length ? <Tbl head={["For", ">Fee %", "From", "Note"]} rows={f.rules.map((r) => [r.name, r.feeBps / 100, d(r.effectiveFrom), r.note])} /> : <Empty>No special rates: everyone has the standard fee.</Empty>}
      {role.write && <div className="fin-charts mt16">
        <section className="card"><h2 className="b" style={{ ...H2, marginTop: 0 }}>Rate for a customer</h2><AdminOpForm op="fee_rule" endpoint={E} extra={{ scope: "org" }} submit="Save rate" fields={[{ name: "scopeId", label: "Store", type: "select", options: f.orgs.map((o) => [o.id, o.n]) }, { name: "pct", label: "Fee %", type: "number", step: "0.01", required: true }, { name: "from", label: "Orders from", type: "date", value: istYmd(new Date()), required: true }, { name: "note", label: "Reason", required: true }]} /></section>
        <section className="card"><h2 className="b" style={{ ...H2, marginTop: 0 }}>Rate for a store plan</h2><AdminOpForm op="fee_rule" endpoint={E} extra={{ scope: "plan" }} submit="Save rate" fields={[{ name: "scopeId", label: "Plan", type: "select", options: f.plans.map((o) => [o.id, o.name]) }, { name: "pct", label: "Fee %", type: "number", step: "0.01", required: true }, { name: "from", label: "Orders from", type: "date", value: istYmd(new Date()), required: true }, { name: "note", label: "Reason", required: true }]} /></section>
        <section className="card"><h2 className="b" style={{ ...H2, marginTop: 0 }}>Buyer returned goods after delivery</h2><p className="small muted">Gives back the fee of the returned part: credit note + wallet credit.</p><AdminOpForm op="fee_return" endpoint={E} submit="Return the fee" confirmText="Make a credit note and credit the wallet?" fields={[{ name: "order", label: "Store order number or ID", required: true }, { name: "returned", label: "Value returned to the buyer ₹", type: "number", step: "0.01", required: true }, { name: "reason", label: "Reason", required: true }]} /></section>
      </div>}
    </>
  );
}
