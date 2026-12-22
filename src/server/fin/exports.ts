import "server-only";
import { and, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { zip } from "@/server/zip";
import { newId } from "@/server/util/ids";
import { stateName } from "@/lib/gst";
import { ACCOUNTS, istYmd, periodRange } from "@/lib/fin";
import { payoutRef, payoutStatement, statementPdf, xlsxBook } from "@/server/cod/statement";
import { documentPdf } from "@/server/gst/pdf";
import { companyTax } from "@/server/gst/posting";
import { awbCharges, documentById, documents, summary, type AwbRow, type DocRow } from "@/server/gst/reports";
import { FinError } from "./approvals";

const R = (p: number | null | undefined) => Math.round(p ?? 0) / 100;
const day = (d: Date | null | undefined) => (d ? istYmd(d) : "");
const safe = (n: string) => n.replace(/[\\/:*?"<>|]+/g, "-");
const KIND: Record<string, string> = { invoice: "Tax invoice", credit_note: "Credit note", debit_note: "Debit note" };
const sg = (k: string) => (k === "credit_note" ? -1 : 1);

/** GSTR-1 periods Vishwaship has filed (with ARN): only then a document is shown as reported. */
async function reported() {
  const db = await getDb(), F = schema.gstFilings;
  return new Map((await db.select().from(F).where(and(eq(F.returnType, "GSTR-1"), inArray(F.status, ["filed", "reconciled"])))).map((f) => [f.period, f.filedOn ?? ""]));
}
export async function codStatement(orgId: string, from: Date, to: Date) {
  const db = await getDb(), I = schema.codRemittanceItems, M = schema.codRemittances, S = schema.shipments, O = schema.orders, C = schema.codReceipts;
  // delivered COD orders of the period, with what the courier paid and what was remitted
  const rows = await db.select({ awb: S.awb, order: O.orderNumber, courier: S.carrierName, buyer: O.consignee, delivered: S.deliveredAt, cod: O.codAmountPaise, got: C.amountPaise, gotOn: C.remittedOn, rem: M.id, st: M.status, paidAt: M.paidAt, utr: M.reference, item: I.codPaise })
    .from(S).innerJoin(O, eq(O.id, S.orderId)).leftJoin(C, eq(C.shipmentId, S.id)).leftJoin(I, eq(I.shipmentId, S.id)).leftJoin(M, eq(M.id, I.remittanceId))
    .where(and(eq(S.orgId, orgId), eq(O.paymentType, "cod"), eq(S.status, "delivered"), gte(S.deliveredAt, from), lte(S.deliveredAt, to))).orderBy(desc(S.deliveredAt)).limit(10_000);
  const seen = new Map<string, (typeof rows)[number]>();
  for (const r of rows) { const k = r.awb ?? r.order, c = seen.get(k); if (!c || c.st === "cancelled" || (r.st === "paid" && c.st !== "paid")) seen.set(k, r); }
  return [...seen.values()].map((r) => { const on = r.st && r.st !== "cancelled", paid = r.st === "paid" ? r.item ?? 0 : 0; return { ...r, buyer: (r.buyer as { name?: string } | null)?.name ?? "", remittedPaise: paid, pendingPaise: Math.max(0, r.cod - paid), status: r.st === "paid" ? "Remitted" : on ? "Scheduled" : r.got != null ? "Received from courier" : "Waiting for courier", utr: r.st === "paid" ? r.utr : null, paidAt: r.st === "paid" ? r.paidAt : null, rem: on ? r.rem : null }; });
}
export async function walletRows(orgId: string, from: Date, to: Date) {
  const db = await getDb(), E = schema.ledgerEntries;
  const rows = await db.select({ e: E, method: schema.recharges.method, pay: schema.recharges.razorpayPaymentId, pay2: schema.recharges.providerPaymentId, utr: schema.recharges.utr, req: schema.recharges.requestNumber }).from(E).innerJoin(schema.wallets, eq(schema.wallets.id, E.walletId)).leftJoin(schema.recharges, and(eq(E.kind, "recharge_credit"), eq(schema.recharges.id, E.refId)))
    .where(and(eq(schema.wallets.orgId, orgId), gte(E.createdAt, from), lte(E.createdAt, to))).orderBy(E.createdAt).limit(20_000);
  return rows.filter((r) => r.e.amountPaise !== 0);
}

const REG = ["Type", "Number", "Date", "GST period", "Against invoice", "Supplier GSTIN", "Supplier", "Your GSTIN", "Billed to", "Place of supply", "SAC", "Rate %", "Taxable", "CGST", "SGST", "UTGST", "IGST", "GST total", "Total", "Reverse charge", "Reason", "Issued by Vishwaship", "Reported in GSTR-1", "In your GSTR-2B", "ITC"];
/** The customer's workbook for the CA: 9 sheets, only the customer's own data, no courier cost or margin. */
export async function customerWorkbook(orgId: string, from: Date, to: Date) {
  const [s, docs, awb, wal, cod, rep, co] = await Promise.all([summary(orgId, from, to), documents(orgId, from, to), awbCharges(orgId, from, to, "all"), walletRows(orgId, from, to), codStatement(orgId, from, to), reported(), companyTax()]);
  const reg = (d: DocRow) => { const k = sg(d.kind); return [KIND[d.kind], d.number, day(d.docDate), d.tax.taxPeriod, d.originalNumber ?? "", d.supplierName ? d.supplierGstin ?? "" : d.tax.supplierGstin ?? "", d.supplierName ?? co.legalName, d.tax.recipientGstin ?? "Unregistered", d.tax.recipientName ?? "", `${d.tax.placeOfSupply ?? ""} ${stateName(d.tax.placeOfSupply)}`.trim(), d.tax.sac, d.rateBps != null ? d.rateBps / 100 : "Mixed", k * R(d.taxablePaise), k * R(d.tax.cgstPaise), k * R(d.tax.sgstPaise), k * R(d.tax.utgstPaise), k * R(d.tax.igstPaise), k * R(d.gstPaise), k * R(d.totalPaise), "No", d.reason ?? "", "Yes", d.supplierName ? "Ask the franchise" : rep.has(d.tax.taxPeriod) ? `Yes, filed ${rep.get(d.tax.taxPeriod)}` : "Not yet", "Not verified", "For your CA to decide"]; };
  const months = [...new Set(docs.map((d) => d.tax.taxPeriod))].sort();
  const sum = (m: string, k: string | null, f: (d: DocRow) => number) => docs.filter((d) => d.tax.taxPeriod === m && (!k || d.kind === k)).reduce((t, d) => t + (k ? 1 : sg(d.kind)) * f(d), 0);
  const line = (r: AwbRow) => [R(r.taxablePaise), r.rateBps != null ? r.rateBps / 100 : "", R(r.split.cgstPaise), R(r.split.sgstPaise + r.split.utgstPaise), R(r.split.igstPaise), R(r.gstPaise), R(r.grossPaise), r.document ?? "Not invoiced yet", day(r.documentDate)];
  const LINE = ["Taxable", "Rate %", "CGST", "SGST / UTGST", "IGST", "GST total", "Total", "Document", "Document date"];
  const isStore = (r: AwbRow) => /online store|store fee|store plan/i.test(r.description);
  const db = await getDb(), O = schema.storeOrders;
  const fees = await db.select().from(O).where(and(eq(O.orgId, orgId), gte(O.feeChargedAt, from), lte(O.feeChargedAt, to))).limit(20_000);
  let run = s.wallet.openingPaise;
  const sheets = [
    { name: "Monthly Summary", headers: ["GST month", "Invoices", "Taxable (net of notes)", "CGST", "SGST / UTGST", "IGST", "GST (net)", "Credit notes", "Debit notes", "Net billed", "Reported in GSTR-1"], rows: [...months.map((m) => [m, docs.filter((d) => d.tax.taxPeriod === m && d.kind === "invoice").length, R(sum(m, null, (d) => d.taxablePaise)), R(sum(m, null, (d) => d.tax.cgstPaise)), R(sum(m, null, (d) => d.tax.sgstPaise + d.tax.utgstPaise)), R(sum(m, null, (d) => d.tax.igstPaise)), R(sum(m, null, (d) => d.gstPaise)), R(sum(m, "credit_note", (d) => d.totalPaise)), R(sum(m, "debit_note", (d) => d.totalPaise)), R(sum(m, null, (d) => d.totalPaise)), rep.has(m) ? `Yes, filed ${rep.get(m)}` : "Not yet"]),
      ["Total", s.invoices.count, R(s.net.taxablePaise), R(s.net.split.cgstPaise), R(s.net.split.sgstPaise + s.net.split.utgstPaise), R(s.net.split.igstPaise), R(s.net.gstPaise), R(s.creditNotes.totalPaise), R(s.debitNotes.totalPaise), R(s.net.totalPaise), ""], [], [`Period ${day(from)} to ${day(to)} (India time). COD and wallet recharges are not purchases and are not in this sheet.`]], text: [0] },
    { name: "Purchase Register", headers: REG, rows: docs.filter((d) => d.kind === "invoice").map(reg), text: [1, 5, 7, 10] },
    { name: "Shipping Details", headers: ["AWB", "Order", "Courier", "Status", "Booked", "Delivered", "Charge", "Description", ...LINE], rows: awb.rows.map((r) => [r.awb, r.orderNumber, r.courier, r.status.replace(/_/g, " "), day(r.bookedAt), day(r.deliveredAt), r.chargeLabel, r.description, ...line(r)]), text: [0, 1, 15] },
    { name: "WhatsApp & Other Services", headers: ["Reference", "Service", ...LINE], rows: awb.nonShipment.filter((r) => !isStore(r)).map((r) => [r.orderNumber, r.description, ...line(r)]), text: [0, 9] },
    { name: "Online Store Service Fees", headers: ["Order", "Order date", "Payment", "Order value the fee is on", "Fee rate %", "Fee (taxable)", "GST", "Total fee", "Charged on", "Taken from", "Status"], rows: [...fees.map((o) => [o.number, day(o.createdAt), o.paymentMethod === "cod" ? "COD" : "Prepaid", R(o.feeBasePaise ?? o.totalPaise), o.feeBps != null ? o.feeBps / 100 : "", R((o.feePaise ?? 0) - (o.feeGstPaise ?? 0)), R(o.feeGstPaise), R(o.feePaise), day(o.feeChargedAt), o.feeVia === "cod" ? "COD payout" : "Wallet", o.feePaise ? "Charged (delivered)" : "No fee (free period)"]), ...awb.nonShipment.filter((r) => isStore(r) && /plan/i.test(r.description)).map((r) => [r.orderNumber, "", "Plan", "", "", R(r.taxablePaise), R(r.gstPaise), R(r.grossPaise), day(r.documentDate), "Wallet", r.description])], text: [0] },
    { name: "Credit & Debit Notes", headers: REG, rows: docs.filter((d) => d.kind !== "invoice").map(reg), text: [1, 4, 5, 7, 10] },
    { name: "Wallet Transactions", headers: ["Date", "Particulars", "Type", "Reference", "Paid through", "Payment ID / UTR", "Money in", "Money out", "Balance"], rows: [["", "Opening balance", "", "", "", "", "", "", R(s.wallet.openingPaise)], ...wal.map(({ e, method, pay, pay2, utr, req }) => { run += e.amountPaise; return [day(e.createdAt), e.memo ?? "", e.kind.replace(/_/g, " "), req ?? e.refId ?? "", method ?? "", pay ?? pay2 ?? utr ?? "", e.amountPaise > 0 ? R(e.amountPaise) : "", e.amountPaise < 0 ? R(-e.amountPaise) : "", R(run)]; }), [], ["", "A recharge is your own money added to the wallet. It is not an expense and has no GST invoice of its own."]], text: [3, 5] },
    { name: "COD Settlement Recon", headers: ["AWB", "Order", "Courier", "Buyer", "Delivered", "COD collected", "Received from courier on", "Payout ref", "Remitted", "Remitted on", "UTR", "Pending", "Status"], rows: [...cod.map((c) => [c.awb ?? "", c.order, c.courier, c.buyer, day(c.delivered), R(c.cod), day(c.gotOn), c.rem ? payoutRef(c.rem) : "", R(c.remittedPaise), day(c.paidAt), c.utr ?? "", R(c.pendingPaise), c.status]), ["Total", "", "", "", "", R(cod.reduce((t, c) => t + c.cod, 0)), "", "", R(cod.reduce((t, c) => t + c.remittedPaise, 0)), "", "", R(cod.reduce((t, c) => t + c.pendingPaise, 0)), ""], [], ["NOT A TAX INVOICE. COD is your buyers' payment for your goods: your sale, not a Vishwaship charge."]], text: [0, 1, 7, 10] },
    { name: "GSTR-2B Reconciliation", headers: ["Number", "Date", "GST month", "Taxable", "GST", "Issued by Vishwaship", "Reported in GSTR-1", "In your GSTR-2B", "Your CA's remark"], rows: [...docs.filter((d) => d.tax.recipientGstin).map((d) => [d.number, day(d.docDate), d.tax.taxPeriod, sg(d.kind) * R(d.taxablePaise), sg(d.kind) * R(d.gstPaise), "Yes", rep.has(d.tax.taxPeriod) ? `Yes, filed ${rep.get(d.tax.taxPeriod)}` : "Not yet", "Not verified", ""]), [], ["Vishwaship cannot see your GST portal. Your CA fills the GSTR-2B column from your own GSTR-2B; input tax credit is for your CA to decide."]], text: [0, 2] },
  ];
  return { buffer: Buffer.from(await xlsxBook(sheets)), docs, truncated: awb.truncated };
}

async function pick(orgId: string | null, ids: string[]) {
  const out: DocRow[] = [];
  for (const id of ids.slice(0, 500)) { const d = await documentById(id, orgId ?? undefined); if (d) out.push(d); }
  return out;
}
export async function combinedPdf(docs: DocRow[]): Promise<Uint8Array> {
  if (!docs.length) throw new FinError("No documents in this period");
  const out = await PDFDocument.create(), co = await companyTax();
  for (const d of docs) { const p = await PDFDocument.load(await documentPdf(d, co), { ignoreEncryption: true }); for (const pg of await out.copyPages(p, p.getPageIndices())) out.addPage(pg); }
  return out.save();
}
const FOLDER: Record<string, string> = { invoice: "Tax-Invoices", credit_note: "Credit-Notes", debit_note: "Debit-Notes" };
type File = { name: string; data: Buffer | Uint8Array | string };
async function docFiles(root: string, docs: DocRow[]): Promise<File[]> {
  const co = await companyTax(), out: File[] = [];
  for (const d of docs) out.push({ name: `${root}/1-GST-Documents/${FOLDER[d.kind]}/${safe(d.number)}.pdf`, data: await documentPdf(d, co) });
  return out;
}

export type ExportParams = { from: string; to: string; format: "package" | "xlsx" | "zip" | "pdf" | "register"; ids?: string[]; kind?: string };
/** Build one download. orgId = the customer it is for; null = Vishwaship's own (staff). */
export async function build(orgId: string | null, p: ExportParams): Promise<{ name: string; data: Buffer; mime: string }> {
  const from = new Date(`${p.from}T00:00:00+05:30`), to = new Date(`${p.to}T23:59:59.999+05:30`), span = `${p.from}_to_${p.to}`, db = await getDb();
  const Z = "application/zip", X = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const list = async () => {
    if (p.ids?.length) return pick(orgId, p.ids);
    if (orgId) return (await documents(orgId, from, to)).filter((d) => !p.kind || d.kind === p.kind);
    const D = schema.billingDocuments;
    const rows = await db.select({ id: D.id }).from(D).where(and(gte(D.docDate, from), lte(D.docDate, to), isNull(D.issuerFranchiseId), p.kind ? eq(D.kind, p.kind) : undefined)).orderBy(D.docDate).limit(500);
    return pick(null, rows.map((r) => r.id));
  };
  if (p.format === "pdf") return { name: `Vishwaship_Documents_${span}.pdf`, data: Buffer.from(await combinedPdf(await list())), mime: "application/pdf" };
  if (p.format === "zip") { const d = await list(); if (!d.length) throw new FinError("No documents in this period"); return { name: `Vishwaship_Documents_${span}.zip`, data: Buffer.from(zip(await docFiles(`Vishwaship_Documents_${span}`, d))), mime: Z }; }
  if (!orgId) return { name: `Vishwaship_Accounts_${span}.xlsx`, data: await booksWorkbook(from, to), mime: X };
  const w = await customerWorkbook(orgId, from, to);
  if (p.format === "xlsx") return { name: `Vishwaship_GST_${span}.xlsx`, data: w.buffer, mime: X };
  const root = `Vishwaship_CA_Package_${span}`, M = schema.codRemittances;
  const files: File[] = [{ name: `${root}/GST_Workbook_${span}.xlsx`, data: w.buffer }, ...(await docFiles(root, w.docs))];
  for (const r of await db.select({ id: M.id }).from(M).where(and(eq(M.orgId, orgId), eq(M.status, "paid"), gte(M.paidAt, from), lte(M.paidAt, to)))) { const s = await payoutStatement(r.id, orgId); if (s) files.push({ name: `${root}/2-Statements-NOT-TAX-INVOICES/COD_Settlement_${s.ref}.pdf`, data: await statementPdf(s) }); }
  files.push({ name: `${root}/README.txt`, data: [`Vishwaship package for your CA, ${p.from} to ${p.to} (India time)`, "", "GST_Workbook: 9 sheets (summary, purchase register, shipping, WhatsApp and other services, store fees, notes, wallet, COD, GSTR-2B).", "1-GST-Documents: tax invoices, credit notes and debit notes exactly as issued.", "2-Statements-NOT-TAX-INVOICES: COD settlement statements. COD is your buyers' money, not a Vishwaship charge.", "", "'Reported in GSTR-1' says Yes only after Vishwaship's return is filed. Vishwaship cannot see your GSTR-2B.", "Input tax credit is for your CA to decide.", ...(w.truncated ? ["", "Shipping Details has the latest 5,000 shipments; download a shorter period for the rest."] : [])].join("\r\n") });
  return { name: `${root}.zip`, data: Buffer.from(zip(files)), mime: Z };
}

/** Vishwaship's own books for the CA: trial balance, P&L, balance sheet working, party balances and the journal. */
export async function booksWorkbook(from: Date, to: Date) {
  const { balances, ledgerRows, partyBalances, partyNames, statement, syncLedger } = await import("./ledger");
  await syncLedger();
  const [tb, period, names, rec, wal, sup, cod, jr] = await Promise.all([balances(to), balances(to, from), partyNames(), partyBalances("1100", to), partyBalances("2100", to), partyBalances("2200", to), partyBalances("2300", to), ledgerRows({ from, to, limit: 50_000 })]);
  const pl = statement(period), bs = statement(tb), of = (t: string, b = tb) => b.filter((x) => x.type === t);
  const party = (r: typeof rec, s: 1 | -1) => r.map((x) => [x.name, s * R(x.balancePaise)]);
  return Buffer.from(await xlsxBook([
    { name: "Trial Balance", headers: ["Account", "Name", "Type", "Debit", "Credit"], rows: [...tb.map((x) => [x.account, x.name, x.type, x.balancePaise > 0 ? R(x.balancePaise) : "", x.balancePaise < 0 ? R(-x.balancePaise) : ""]), ["", "Total", "", R(tb.reduce((t, x) => t + Math.max(0, x.balancePaise), 0)), R(tb.reduce((t, x) => t + Math.max(0, -x.balancePaise), 0))]], text: [0] },
    { name: "Profit and Loss", headers: ["Item", "Amount"], rows: [...of("income", period).map((x) => [x.name, -R(x.balancePaise)]), ["Total income (before GST)", R(pl.incomePaise)], ...of("expense", period).map((x) => [x.name, R(x.balancePaise)]), ["Total expenses", R(pl.expensePaise)], ["Profit (working, before CA adjustments)", R(pl.profitPaise)]] },
    { name: "Balance Sheet working", headers: ["Item", "Amount"], rows: [["ASSETS"], ...of("asset").map((x) => [x.name, R(x.balancePaise)]), ["Total assets", R(bs.assetsPaise)], ["LIABILITIES"], ...of("liability").map((x) => [x.name, -R(x.balancePaise)]), ["Profit since the books began", R(bs.profitPaise)], ["Total liabilities and profit", R(bs.liabilitiesPaise + bs.profitPaise)], [], ["Capital, opening balances, fixed assets, loans, salaries and cash are not recorded in the platform: the CA adds them."]] },
    { name: "Customers", headers: ["Customer", "Receivable (minus = used, not invoiced)"], rows: party(rec, 1) }, { name: "Customer wallets", headers: ["Customer", "Unused balance (liability)"], rows: party(wal, -1) },
    { name: "Suppliers", headers: ["Supplier", "Payable"], rows: party(sup, -1) }, { name: "COD payable", headers: ["Customer", "COD held for customer"], rows: party(cod, -1) },
    { name: "Journal", headers: ["Date", "Journal", "Account", "Name", "Party", "Debit", "Credit", "Memo", "Source"], rows: jr.rows.map((r) => [day(r.date), r.journalId, r.account, ACCOUNTS[r.account]?.name ?? "", names(r.party), R(r.debitPaise), R(r.creditPaise), r.memo, `${r.sourceType}:${r.sourceId}`]), text: [2] },
  ]));
}

// ---------------- prepared in the background ----------------
export async function requestExport(by: { userId: string; kind: "staff" | "customer" }, orgId: string | null, p: ExportParams) {
  const db = await getDb(), T = schema.exportJobs;
  const open = await db.select({ id: T.id }).from(T).where(and(orgId ? eq(T.orgId, orgId) : isNull(T.orgId), inArray(T.status, ["queued", "running"])));
  if (open.length >= 3) throw new FinError("Three downloads are already being prepared. Please wait for them.");
  const id = newId("exp");
  await db.insert(T).values({ id, orgId, kind: p.format, params: p, requestedBy: by.userId });
  await (await import("@/server/jobs/runner")).enqueue("billing.export", { id }, { dedupeKey: `billing.export:${id}` });
  await audit({ actorUserId: by.userId, actorKind: by.kind, orgId, action: "billing.export_request", targetType: "export", targetId: id, details: { ...p, ids: p.ids?.length ?? 0 } });
  return id;
}
export async function runExport(id: string) {
  const db = await getDb(), T = schema.exportJobs;
  const [j] = await db.select().from(T).where(eq(T.id, id));
  if (!j || j.status === "done") return;
  await db.update(T).set({ status: "running" }).where(eq(T.id, id));
  try {
    const f = await build(j.orgId, j.params as ExportParams), { newKey, putPrivate } = await import("@/server/storage");
    const key = newKey("exports", f.name.split(".").pop() ?? "zip"); await putPrivate(key, f.data);
    await db.update(T).set({ status: "done", fileKey: key, fileName: f.name, sizeBytes: f.data.length, finishedAt: new Date() }).where(eq(T.id, id));
    if (j.orgId) await db.insert(schema.inAppAlerts).values({ id: `al_${id}`, orgId: j.orgId, kind: "billing", title: "Your GST download is ready", href: "/portal/billing/gst/?tab=reports" }).onConflictDoNothing();
  } catch (e) { await db.update(T).set({ status: "failed", error: e instanceof FinError ? e.message : "Could not be prepared. Try a shorter period.", finishedAt: new Date() }).where(eq(T.id, id)); if (!(e instanceof FinError)) console.error("[billing.export]", (e as Error).message); }
}
export async function exportList(orgId: string | null) {
  const db = await getDb(), T = schema.exportJobs;
  return db.select().from(T).where(orgId ? eq(T.orgId, orgId) : isNull(T.orgId)).orderBy(desc(T.createdAt)).limit(10);
}
/** The finished file; orgId null = staff export. A customer can only open the customer's own. */
export async function exportFile(id: string, orgId: string | null) {
  const db = await getDb(), T = schema.exportJobs;
  const [j] = await db.select().from(T).where(and(eq(T.id, id), orgId ? eq(T.orgId, orgId) : isNull(T.orgId)));
  if (!j?.fileKey) return null;
  return { name: j.fileName ?? "download", data: await (await import("@/server/storage")).getPrivate(j.fileKey) };
}
export const monthParams = (period: string): Pick<ExportParams, "from" | "to"> => { const r = periodRange(period); return { from: istYmd(r.from), to: istYmd(r.to) }; };
