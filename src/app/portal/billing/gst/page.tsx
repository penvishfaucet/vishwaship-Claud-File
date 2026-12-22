import Link from "next/link";
import { Download, FileSpreadsheet, FileText, Info } from "lucide-react";
import { formatINR } from "@/lib/money";
import { PRESETS, istFrom, istTo, presetRange, stateName, type PresetKey } from "@/lib/gst";
import { periodLabel } from "@/lib/fin";
import { AdminOpForm, type OpField } from "@/components/admin/AdminOpForm";
import { portalContext } from "@/server/portal/context";
import { AWB_VIEWS, awbCharges, documents, summary, type AwbView, type DocRow } from "@/server/gst/reports";
import type { DocLine } from "@/server/gst/posting";
import { payoutRef } from "@/server/cod/statement";
import { codStatement, exportList, walletRows } from "@/server/fin/exports";
import { registrations } from "@/server/fin/registrations";

export const dynamic = "force-dynamic";
export const metadata = { title: "GST & Billing — Vishwaship" };

type SP = Promise<Record<string, string | undefined>>;
const TABS = [
  { key: "invoices", label: "Tax Invoices" }, { key: "monthly", label: "Monthly Billing" }, { key: "credit", label: "Credit Notes" }, { key: "debit", label: "Debit Notes" },
  { key: "wallet", label: "Wallet Statements" }, { key: "cod", label: "COD Settlement Statements" }, { key: "reports", label: "GST Reports" }, { key: "profile", label: "GST Profile" },
] as const;
const d = (x: Date | null | undefined) => (x ? x.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—");
const R = { textAlign: "right" as const }, H2 = { fontSize: 16, margin: "18px 0 8px" }, F = formatINR, API = "/api/portal/billing/gst/";
const SHOW = 300;
const SERVICES: Array<[string, string]> = [["shipping", "Shipping"], ["same_day", "Same day delivery"], ["notifications", "WhatsApp & notifications"], ["store", "Online store"], ["subscription", "Subscriptions"], ["early_cod", "Early COD"], ["other", "Other"]];
type Cell = React.ReactNode;
const Tbl = ({ head, rows }: { head: Cell[]; rows: Cell[][] }) => { const r = head.map((h) => typeof h === "string" && h[0] === ">"); return <div className="card p0 tbl-wrap"><table className="tbl"><thead><tr>{head.map((h, i) => <th key={i} style={r[i] ? R : undefined}>{r[i] ? (h as string).slice(1) : h}</th>)}</tr></thead><tbody>{rows.map((c, i) => <tr key={i}>{c.map((x, k) => <td key={k} className="small" style={r[k] ? R : undefined}>{x}</td>)}</tr>)}</tbody></table></div>; };
const Empty = ({ children }: { children: Cell }) => <div className="card empty"><p className="muted">{children}</p></div>;
const Card = ({ label, value, sub, hl }: { label: string; value: string; sub?: string; hl?: boolean }) => <div className={`card gst-card${hl ? " hl" : ""}`}><span className="tiny muted">{label}</span><b>{value}</b>{sub && <span className="tiny">{sub}</span>}</div>;
/** Payment status from the copy stored with the invoice when it was issued. */
const paid = (x: DocRow) => { const s = x.settlement as { duePaise?: number } | null; return x.kind !== "invoice" || x.source === "external" ? "—" : !s ? "Wallet" : (s.duePaise ?? 0) > 0 ? `Due ${F(s.duePaise!)}` : "Paid"; };

export default async function GstPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams, ctx = await portalContext(), org = ctx.org.id;
  const tab = TABS.find((t) => t.key === sp.tab)?.key ?? "invoices";
  const preset = (PRESETS.some((p) => p.key === sp.preset) ? sp.preset : tab === "monthly" ? "this_fy" : "this_month") as PresetKey;
  const r = presetRange(preset, new Date(), { from: sp.from, to: sp.to }), from = istFrom(r.from), to = istTo(r.to);
  const q = sp.q?.trim().slice(0, 60) || undefined, service = SERVICES.find(([k]) => k === sp.service)?.[0], gstin = sp.gstin || undefined, status = sp.status === "paid" || sp.status === "due" ? sp.status : undefined;
  const qs = (over: Record<string, string | undefined>) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ tab, preset, from: preset === "custom" ? r.from : undefined, to: preset === "custom" ? r.to : undefined, q, service, gstin, status, view: sp.view, ...over })) if (v) u.set(k, v); return `?${u}`; };
  const dl = (format: string, kind?: string) => `${API}?${new URLSearchParams({ preset: "custom", from: r.from, to: r.to, format, ...(kind ? { kind } : {}) })}`;
  const dated = tab !== "profile", isDocs = ["invoices", "credit", "debit"].includes(tab);
  const s = dated ? await summary(org, from, to) : null;

  return (
    <>
      <div className="page-h">
        <div><p className="small muted" style={{ margin: 0 }}>Billing</p><h1>GST &amp; Billing</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Tax invoices, notes, wallet and COD statements, and one download for your CA.</p></div>
        {dated && <div className="row wrap" style={{ gap: 8 }}><a className="btn btn-orange" href={dl("package")}><Download size={16} aria-hidden /> Download for CA</a><a className="btn btn-outline" href={dl("xlsx")}><FileSpreadsheet size={16} aria-hidden /> GST Excel</a></div>}
      </div>
      <nav className="gst-presets mb12" aria-label="GST & Billing sections">{TABS.map((t) => <Link key={t.key} href={`?${new URLSearchParams({ tab: t.key, ...(sp.preset ? { preset, ...(preset === "custom" ? { from: r.from, to: r.to } : {}) } : {}) })}`} className={`chip${t.key === tab ? " on" : ""}`} aria-current={t.key === tab ? "page" : undefined}>{t.label}</Link>)}</nav>

      {dated && <form className="card mb12 gst-filter" method="get">
        <div className="gst-presets" role="group" aria-label="Period">{PRESETS.filter((p) => p.key !== "custom").map((p) => <Link key={p.key} href={qs({ preset: p.key, from: undefined, to: undefined })} className={`chip${p.key === preset ? " on" : ""}`} aria-current={p.key === preset ? "true" : undefined}>{p.label}</Link>)}</div>
        <div className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
          <input type="hidden" name="tab" value={tab} /><input type="hidden" name="preset" value="custom" />
          <label className="field" style={{ margin: 0 }}><span className="tiny muted">From</span><input className="input" type="date" name="from" defaultValue={r.from} /></label>
          <label className="field" style={{ margin: 0 }}><span className="tiny muted">To</span><input className="input" type="date" name="to" defaultValue={r.to} /></label>
          {(isDocs || tab === "reports") && <label className="field grow" style={{ margin: 0, minWidth: 180 }}><span className="tiny muted">AWB, invoice or note number</span><input className="input" name="q" defaultValue={q ?? ""} /></label>}
          {isDocs && <label className="field" style={{ margin: 0 }}><span className="tiny muted">Service</span><select className="select" name="service" defaultValue={service ?? ""}><option value="">All services</option>{SERVICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>}
          {tab === "invoices" && <label className="field" style={{ margin: 0 }}><span className="tiny muted">Status</span><select className="select" name="status" defaultValue={status ?? ""}><option value="">All</option><option value="paid">Paid</option><option value="due">Due</option></select></label>}
          {isDocs && <label className="field" style={{ margin: 0 }}><span className="tiny muted">GSTIN</span><input className="input" name="gstin" defaultValue={gstin ?? ""} maxLength={15} size={16} /></label>}
          <button className="btn btn-navy">Apply</button>
        </div>
        <p className="tiny muted" style={{ margin: "8px 0 0" }}>{r.label}: {d(from)} – {d(to)} · India time · Financial year April–March{ctx.org.gstin ? ` · Billing GSTIN ${ctx.org.gstin}` : " · No GSTIN on your profile (unregistered)"}</p>
      </form>}

      {s && isDocs && <section className="gst-cards mb12" aria-label="Period summary">
        <Card label="Taxable services" value={F(s.invoices.taxablePaise)} sub={`${s.invoices.count} invoice${s.invoices.count === 1 ? "" : "s"}`} />
        <Card label="GST charged" value={F(s.invoices.gstPaise)} sub={([["CGST", s.invoices.split.cgstPaise], ["SGST", s.invoices.split.sgstPaise], ["UTGST", s.invoices.split.utgstPaise], ["IGST", s.invoices.split.igstPaise]] as Array<[string, number]>).filter(([, v]) => v).map(([k, v]) => `${k} ${F(v)}`).join(" · ") || "—"} />
        <Card label="Invoice total" value={F(s.invoices.totalPaise)} />
        <Card label="Credit notes" value={`−${F(s.creditNotes.totalPaise)}`} sub={`Debit notes +${F(s.debitNotes.totalPaise)}`} />
        <Card label="Net billed" value={F(s.net.totalPaise)} sub={`Taxable ${F(s.net.taxablePaise)} + GST ${F(s.net.gstPaise)}`} hl />
        <Card label="Wallet balance now" value={F(ctx.walletAvailable)} sub={ctx.walletPosted < 0 ? `Outstanding ${F(-ctx.walletPosted)}` : "Nothing outstanding"} />
      </section>}

      {tab === "invoices" && <Docs org={org} kind="invoice" {...{ from, to, q, service, gstin, status, dl }} />}
      {tab === "credit" && <Docs org={org} kind="credit_note" {...{ from, to, q, service, gstin, dl }} />}
      {tab === "debit" && <Docs org={org} kind="debit_note" {...{ from, to, q, service, gstin, dl }} />}
      {tab === "monthly" && <Monthly org={org} from={from} to={to} />}
      {tab === "wallet" && s && <Wallet org={org} from={from} to={to} open={s.wallet.openingPaise} close={s.wallet.closingPaise} recharged={s.payments.amountPaise} used={s.wallet.usedPaise} back={s.wallet.backPaise} />}
      {tab === "cod" && <Cod org={org} from={from} to={to} />}
      {tab === "reports" && <Reports org={org} from={from} to={to} q={q} view={sp.view} qs={qs} dl={dl} prepared={!!sp.prepared} />}
      {tab === "profile" && <Profile org={org} />}
      {isDocs && <p className="tiny muted mt8" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}><Info size={14} aria-hidden style={{ flexShrink: 0, marginTop: 1 }} />For you these are purchases. Recharges and COD are not in these figures: a recharge is your own money, and COD is your buyers&apos; payment for your goods. Match the invoices with your GSTR-2B; input tax credit is for your CA to decide.{s?.derived ? " Some older documents show a GST split worked out from your current GSTIN." : ""}</p>}
    </>
  );
}

async function Docs({ org, kind, from, to, q, service, gstin, status, dl }: { org: string; kind: string; from: Date; to: Date; q?: string; service?: string; gstin?: string; status?: string; dl: (f: string, k?: string) => string }) {
  const all = await documents(org, from, to, q);
  const docs = all.filter((x) => x.kind === kind && (!service || ((x.lines as DocLine[] | null) ?? []).some((l) => (l.service ?? "shipping") === service)) && (!gstin || x.tax.recipientGstin === gstin.trim().toUpperCase()) && (!status || (status === "due") === paid(x).startsWith("Due")));
  if (!docs.length) return <Empty>{kind === "invoice" ? "No tax invoices" : kind === "credit_note" ? "No credit notes" : "No debit notes"} in this period.</Empty>;
  return (
    <form action={API} method="get">
      <div className="row wrap mb12" style={{ gap: 8 }}>
        <button className="btn btn-sm btn-navy" name="format" value="pdf">Selected in one PDF</button><button className="btn btn-sm btn-outline" name="format" value="pdfs">Selected as ZIP</button>
        <a className="btn btn-sm btn-outline" href={dl("pdf", kind)}>All in one PDF</a><a className="btn btn-sm btn-outline" href={dl("pdfs", kind)}>All as ZIP</a>
      </div>
      <Tbl head={["", "Number", "Date", ...(kind === "invoice" ? ["Period"] : ["Original invoice", "Reason"]), "GSTIN", "Place of supply", ">Taxable", ">CGST", ">SGST / UTGST", ">IGST", ">Total", ...(kind === "invoice" ? ["Payment"] : []), ""]} rows={docs.map((x) => [
        <input key="c" type="checkbox" name="id" value={x.id} aria-label={`Select ${x.number}`} />, <Link key="n" className="link mono b nw" href={`/portal/billing/document/${x.id}/`}>{x.number}</Link>, <span key="d" className="nw">{d(x.docDate)}</span>,
        ...(kind === "invoice" ? [x.periodFrom ? `${d(x.periodFrom)} – ${d(x.periodTo)}` : "—"] : [<span key="o" className="mono">{x.originalNumber ?? "—"}</span>, x.reason ?? "—"]), <span key="g" className="mono">{x.tax.recipientGstin ?? "Unregistered"}</span>, x.tax.placeOfSupply ? `${x.tax.placeOfSupply} ${stateName(x.tax.placeOfSupply)}` : "—",
        F(x.taxablePaise), F(x.tax.cgstPaise), F(x.tax.sgstPaise + x.tax.utgstPaise), F(x.tax.igstPaise), <b key="t">{F(x.totalPaise)}</b>, ...(kind === "invoice" ? [paid(x)] : []),
        <a key="p" className="btn btn-sm btn-outline nw" href={`${API}document/${x.id}/`} target="_blank" rel="noreferrer"><FileText size={14} aria-hidden /> PDF</a>])} />
    </form>
  );
}

async function Monthly({ org, from, to }: { org: string; from: Date; to: Date }) {
  const docs = await documents(org, from, to), months = [...new Set(docs.map((x) => x.tax.taxPeriod))].sort().reverse();
  if (!months.length) return <Empty>No billing in this period.</Empty>;
  const sum = (m: string, k: string | null, f: (x: DocRow) => number) => docs.filter((x) => x.tax.taxPeriod === m && (!k || x.kind === k)).reduce((t, x) => t + (k ? 1 : x.kind === "credit_note" ? -1 : 1) * f(x), 0);
  return <Tbl head={["Month", ">Invoices", ">Invoice total", ">Credit notes", ">Debit notes", ">Net taxable", ">Net GST", ">Net billed", ""]} rows={months.map((m) => { const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).toISOString().slice(0, 10), p = new URLSearchParams({ preset: "custom", from: `${m}-01`, to: last }); return [
    <Link key="m" className="link b" href={`?tab=invoices&${p}`}>{periodLabel(m)}</Link>, docs.filter((x) => x.tax.taxPeriod === m && x.kind === "invoice").length, F(sum(m, "invoice", (x) => x.totalPaise)), F(sum(m, "credit_note", (x) => x.totalPaise)), F(sum(m, "debit_note", (x) => x.totalPaise)), F(sum(m, null, (x) => x.taxablePaise)), F(sum(m, null, (x) => x.gstPaise)), <b key="b">{F(sum(m, null, (x) => x.totalPaise))}</b>,
    <a key="d" className="btn btn-sm btn-outline nw" href={`${API}?${p}&format=package`}><Download size={14} aria-hidden /> CA package</a>]; })} />;
}

async function Wallet({ org, from, to, open, close, recharged, used, back }: { org: string; from: Date; to: Date; open: number; close: number; recharged: number; used: number; back: number }) {
  const rows = await walletRows(org, from, to);
  let bal = open;
  const lines = rows.map(({ e, method, pay, pay2, utr }) => { bal += e.amountPaise; return [d(e.createdAt), <>{e.memo ?? e.kind.replace(/_/g, " ")}{method && <div className="tiny muted">{method} · {pay ?? pay2 ?? utr ?? ""}</div>}</>, e.amountPaise > 0 ? <span className="t-credit">{F(e.amountPaise)}</span> : "", e.amountPaise < 0 ? <span className="t-debit">{F(-e.amountPaise)}</span> : "", F(bal)] as Cell[]; });
  return (
    <>
      <section className="gst-cards mb12"><Card label="Opening balance" value={F(open)} /><Card label="Recharged" value={F(recharged)} sub="Your own money, not an expense" /><Card label="Used" value={F(used)} sub={`Returned ${F(back)}`} /><Card label="Closing balance" value={F(close)} hl /></section>
      {lines.length ? <Tbl head={["Date", "Particulars", ">Money in", ">Money out", ">Balance"]} rows={[["", "Opening balance", "", "", F(open)], ...lines.slice(0, SHOW)]} /> : <Empty>No wallet entries in this period.</Empty>}
      <p className="tiny muted mt8">This is a statement, not a tax invoice.{lines.length > SHOW ? ` Showing the first ${SHOW} of ${lines.length} entries; the GST Excel has all of them.` : ""}</p>
    </>
  );
}

async function Cod({ org, from, to }: { org: string; from: Date; to: Date }) {
  const rows = await codStatement(org, from, to), t = (k: "cod" | "remittedPaise" | "pendingPaise") => rows.reduce((n, x) => n + x[k], 0);
  return (
    <>
      <p className="note small mb12"><b>NOT A TAX INVOICE.</b> COD is what your buyers paid for your goods. It is your sale, not a Vishwaship charge.</p>
      <section className="gst-cards mb12"><Card label="COD collected (delivered in this period)" value={F(t("cod"))} sub={`${rows.length} orders`} /><Card label="Remitted" value={F(t("remittedPaise"))} /><Card label="Pending" value={F(t("pendingPaise"))} hl /></section>
      {rows.length ? <Tbl head={["AWB", "Order", "Courier", "Buyer", "Delivered", ">COD", "Received from courier", "Payout", ">Remitted", "UTR", ">Pending", "Status"]} rows={rows.slice(0, SHOW).map((x) => [<span key="a" className="mono">{x.awb}</span>, x.order, x.courier, x.buyer, d(x.delivered), F(x.cod), d(x.gotOn), x.rem ? payoutRef(x.rem) : "—", F(x.remittedPaise), <>{x.utr ?? "—"}<div className="tiny muted">{x.paidAt ? d(x.paidAt) : ""}</div></>, F(x.pendingPaise), x.status])} /> : <Empty>No COD orders were delivered in this period.</Empty>}
      <p className="tiny muted mt8">{rows.length > SHOW ? `Showing ${SHOW} of ${rows.length} orders; the GST Excel has all of them. ` : ""}Payout statements with fees and dues: <Link className="link" href="/portal/billing/cod-remittance/">COD Remittance</Link>.</p>
    </>
  );
}

async function Reports({ org, from, to, q, view: v, qs, dl, prepared }: { org: string; from: Date; to: Date; q?: string; view?: string; qs: (o: Record<string, string | undefined>) => string; dl: (f: string, k?: string) => string; prepared: boolean }) {
  const view = (AWB_VIEWS.some((x) => x.key === v) ? v : "all") as AwbView, basis = AWB_VIEWS.find((x) => x.key === view)!;
  const [awb, jobs] = await Promise.all([awbCharges(org, from, to, view, q), exportList(org)]);
  return (
    <>
      {prepared && <p className="note mb12 small">Your download is big, so it is being prepared. It appears below in a minute or two: refresh the page.</p>}
      <section className="card mb12"><h2 className="b" style={{ ...H2, marginTop: 0 }}>Downloads</h2><div className="row wrap" style={{ gap: 8 }}><a className="btn btn-orange" href={dl("package")}>CA package (ZIP)</a><a className="btn btn-outline" href={dl("xlsx")}>GST Excel, 9 sheets</a><a className="btn btn-outline" href={dl("pdf")}>All documents in one PDF</a><a className="btn btn-outline" href={dl("pdfs")}>All PDFs (ZIP)</a></div>
        {jobs.length > 0 && <ul className="small mt8" style={{ paddingLeft: 18 }}>{jobs.map((j) => <li key={j.id}>{j.status === "done" ? <a className="link" href={`${API}?file=${j.id}`}>{j.fileName}</a> : j.status === "failed" ? j.error : "Being prepared…"} <span className="muted">· asked {d(j.createdAt)}</span></li>)}</ul>}</section>
      <h2 className="b" style={H2}>AWB-wise charges <span className="tiny muted">· by {basis.basis}</span></h2>
      <nav className="gst-presets mb12" aria-label="Shipment view">{AWB_VIEWS.map((x) => <Link key={x.key} href={qs({ view: x.key })} className={`chip${x.key === view ? " on" : ""}`} aria-current={x.key === view ? "true" : undefined}>{x.label}</Link>)}</nav>
      {!awb.rows.length ? <Empty>No shipments in this view and period.</Empty> : <><Tbl head={["AWB", "Order", "Status", "Charge", "Document", ">Taxable", ">GST", ">Amount", ">COD value (not a fee)"]} rows={awb.rows.slice(0, SHOW).map((x) => [<span key="a" className="mono b nw">{x.awb}</span>, <span key="o" className="mono">{x.orderNumber}</span>, <>{x.status.replace(/_/g, " ")}{x.deliveredAt && <div className="tiny muted">{d(x.deliveredAt)}</div>}</>, <>{x.chargeLabel}{x.rateBps != null && <span className="tiny muted"> · {x.rateBps / 100}%</span>}</>, x.document ?? <span key="n" className="chip">Not invoiced yet</span>, F(x.taxablePaise), F(x.gstPaise), <b key="g">{F(x.grossPaise)}</b>, x.codValuePaise ? <>{F(x.codValuePaise)}<div className="tiny">{x.codRemittance}</div></> : "—"])} />
        <p className="tiny muted">{awb.rows.length > SHOW ? `Showing ${SHOW} of ${awb.rows.length} lines; the full list is in the Excel and CA download. ` : ""}{awb.truncated ? "Only the latest 5,000 shipments are included; choose a shorter period for the rest. " : ""}Credit notes show as minus amounts. &quot;Not invoiced yet&quot; = charged to your wallet, will be on the next invoice.</p></>}
      {awb.nonShipment.length > 0 && <><h2 className="b" style={H2}>WhatsApp, store and other services <span className="tiny muted">· by document date</span></h2><Tbl head={["Service", "Reference", "Document", ">Taxable", ">GST", ">Amount"]} rows={awb.nonShipment.map((x) => [x.description, x.orderNumber, x.document, F(x.taxablePaise), F(x.gstPaise), <b key="b">{F(x.grossPaise)}</b>])} /></>}
    </>
  );
}

const FIELDS = (r?: { gstin: string; legalName: string; tradeName: string | null; address: unknown; billingEmail: string | null; contactName: string | null; contactPhone: string | null }): OpField[] => { const a = (r?.address ?? {}) as Record<string, string | undefined>; return [
  { name: "gstin", label: "GSTIN", value: r?.gstin, required: true }, { name: "legalName", label: "Legal name (as on the GST certificate)", value: r?.legalName, required: true, wide: true }, { name: "tradeName", label: "Trade name", value: r?.tradeName ?? "" }, { name: "line1", label: "Address", value: a.line1, required: true, wide: true }, { name: "line2", label: "Address line 2", value: a.line2 ?? "" }, { name: "city", label: "City", value: a.city, required: true },
  { name: "state", label: "State", value: a.state, required: true }, { name: "pincode", label: "PIN code", value: a.pincode, required: true }, { name: "billingEmail", label: "Billing email", type: "email", value: r?.billingEmail ?? "" }, { name: "contactName", label: "Contact person", value: r?.contactName ?? "" }, { name: "contactPhone", label: "Phone", type: "tel", value: r?.contactPhone ?? "" }]; };
async function Profile({ org }: { org: string }) {
  const rows = await registrations(org);
  return (
    <>
      <p className="note small mb12">New invoices use the GSTIN marked &quot;In use&quot;. Issued invoices never change. No GSTIN? Leave this empty: you are billed as an unregistered customer.</p>
      {rows.map((g) => <section key={g.id} className="card mb12"><h2 className="b" style={{ ...H2, marginTop: 0 }}><span className="mono">{g.gstin}</span> {g.isDefault && <span className="chip on">In use</span>}</h2>
        <p className="small">{g.legalName}{g.tradeName ? ` (${g.tradeName})` : ""} · PAN {g.gstin.slice(2, 12)} · {stateName(g.gstin.slice(0, 2))} · {g.status === "verified" ? <span className="t-credit">Checked by Vishwaship{g.businessStatus ? `: ${g.businessStatus}` : ""}</span> : g.status === "invalid" ? <span className="t-debit">Could not be confirmed: {g.verifyNote}</span> : "Not checked yet"}</p>
        {!g.isDefault && <AdminOpForm op="reg_default" endpoint={API} fields={[]} extra={{ gstin: g.gstin }} submit="Use for new invoices" />}
        <details className="mt8"><summary className="small link">Change details</summary><AdminOpForm op="reg_save" endpoint={API} submit="Save" fields={FIELDS(g).map((f) => f.name === "gstin" ? { name: "gstin", label: "", type: "hidden", value: g.gstin } : f)} /></details></section>)}
      <section className="card"><h2 className="b" style={{ ...H2, marginTop: 0 }}>{rows.length ? "Add another GSTIN" : "Add your GSTIN"}</h2><AdminOpForm op="reg_save" endpoint={API} submit="Save GSTIN" resetOnSuccess fields={FIELDS()} /></section>
    </>
  );
}
