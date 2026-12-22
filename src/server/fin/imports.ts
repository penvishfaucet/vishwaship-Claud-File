import "server-only";
import { createHash } from "node:crypto";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { parseDay, rupeesToPaise } from "@/server/cod/receipts";
import { parseCsv } from "@/server/orders/bulk";
import { newId } from "@/server/util/ids";
import { isGstin } from "@/lib/gst";
import { isPeriod, istYmd, periodRange } from "@/lib/fin";
import { FinError } from "./approvals";

/**
 * Files the business downloads itself and uploads here: GSTR-2B from the GST portal, and the bank statement.
 * Nothing is fetched from the GST portal or the bank, and nothing is marked matched without a row from such a file.
 */
type Sheet = { name: string; rows: string[][] };
async function sheets(buf: Buffer): Promise<Sheet[]> {
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) return [{ name: "csv", rows: parseCsv(buf.toString("utf8")) }];
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb.worksheets.map((ws) => {
    const rows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (r) => {
      const out: string[] = [];
      for (let c = 1; c <= Math.min(ws.columnCount, 60); c++) {
        const v = r.getCell(c).value as unknown;
        out.push(v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "object" ? String((v as { text?: unknown }).text ?? (v as { result?: unknown }).result ?? ((v as { richText?: Array<{ text: string }> }).richText ?? []).map((t) => t.text).join("")) : String(v));
      }
      rows.push(out);
    });
    return { name: ws.name, rows };
  });
}
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
async function startImport(kind: string, name: string, buf: Buffer, rows: number, period: string | null, actor: string) {
  const db = await getDb();
  const [dup] = await db.select().from(schema.finImports).where(and(eq(schema.finImports.kind, kind), eq(schema.finImports.sha256, sha(buf))));
  if (dup) throw new FinError(`This file was already imported on ${istYmd(dup.createdAt)} (${dup.added} new rows)`);
  const { newKey, putPrivate } = await import("@/server/storage");
  const ext = buf[0] === 0x50 && buf[1] === 0x4b ? "xlsx" : buf[0] === 0x7b ? "json" : "csv";
  const fileKey = newKey(`fin-${kind}`, ext);
  await putPrivate(fileKey, buf);
  return { id: newId("fim"), kind, name: name.slice(0, 120), sha256: sha(buf), rows, added: 0, period, fileKey, createdBy: actor };
}

// ---------------- GSTR-2B ----------------
export type TwoB = { gstin: string; name: string; kind: "invoice" | "credit_note" | "debit_note"; number: string; date: string | null; taxable: number; cgst: number; sgst: number; igst: number; itc: boolean | null };
const P = (v: unknown) => { const n = rupeesToPaise(String(v ?? "0") || "0"); return Number.isFinite(n) ? n : 0; };
const ymd = (v: unknown) => { const d = parseDay(String(v ?? "")); return d ? istYmd(d) : null; };

/** The portal's JSON (data.docdata.b2b / cdnr). Returns the period written in the file too. */
export function twoBFromJson(text: string): { period: string | null; rows: TwoB[] } {
  type Doc = Record<string, unknown> & { items?: Array<Record<string, unknown>> };
  const j = JSON.parse(text) as { data?: { rtnprd?: string; docdata?: { b2b?: Array<{ ctin: string; trdnm?: string; inv?: Doc[] }>; cdnr?: Array<{ ctin: string; trdnm?: string; nt?: Doc[] }> } } };
  const d = j.data, rows: TwoB[] = [];
  const sum = (x: Doc, k: string) => (x[k] != null ? P(x[k]) : (x.items ?? []).reduce((t, i) => t + P(i[k]), 0));
  const push = (s: { ctin: string; trdnm?: string }, x: Doc, kind: TwoB["kind"], number: unknown) => rows.push({ gstin: s.ctin, name: s.trdnm ?? "", kind, number: String(number ?? ""), date: ymd(x.dt), taxable: sum(x, "txval"), cgst: sum(x, "cgst"), sgst: sum(x, "sgst"), igst: sum(x, "igst"), itc: x.itcavl === "Y" ? true : x.itcavl === "N" ? false : null });
  for (const s of d?.docdata?.b2b ?? []) for (const x of s.inv ?? []) push(s, x, "invoice", x.inum);
  for (const s of d?.docdata?.cdnr ?? []) for (const x of s.nt ?? []) push(s, x, x.typ === "D" ? "debit_note" : "credit_note", x.ntnum);
  const m = /^(\d{2})(\d{4})$/.exec(d?.rtnprd ?? "");
  return { period: m ? `${m[2]}-${m[1]}` : null, rows };
}
/** A sheet with a "GSTIN of supplier" column. The portal's Excel writes its headings over two rows. */
export function twoBFromGrid(rows: string[][], sheetName = ""): TwoB[] {
  const h = rows.findIndex((r) => r.some((c) => /gstin\s*of\s*supplier|supplier\s*gstin/i.test(c)));
  if (h < 0) return [];
  const second = rows[h + 1] ?? [], two = !second.some((c) => isGstin(c));
  const head = rows[h].map((c, i) => `${c} ${two ? second[i] ?? "" : ""}`.toLowerCase());
  const col = (re: RegExp) => head.findIndex((c) => re.test(c));
  const c = { g: col(/gstin/), n: col(/trade|legal|supplier name/), no: col(/(invoice|note|document) number/), dt: col(/(invoice|note|document) date/), ty: col(/note type|document type/), tx: col(/taxable value/), i: col(/integrated|igst/), cg: col(/central|cgst/), s: col(/state|sgst/), itc: col(/itc availability/) };
  if (c.g < 0 || c.no < 0 || c.tx < 0) return [];
  const note = /cdnr/i.test(sheetName);
  return rows.slice(h + (two ? 2 : 1)).filter((r) => isGstin(r[c.g])).map((r) => {
    const ty = c.ty >= 0 ? r[c.ty].toLowerCase() : "";
    return { gstin: r[c.g].trim().toUpperCase(), name: c.n >= 0 ? r[c.n] : "", kind: /debit/.test(ty) ? "debit_note" as const : /credit/.test(ty) || note ? "credit_note" as const : "invoice" as const, number: r[c.no].trim(), date: ymd(r[c.dt]), taxable: P(r[c.tx]), igst: P(r[c.i]), cgst: P(r[c.cg]), sgst: P(r[c.s]), itc: c.itc < 0 ? null : /^y/i.test(r[c.itc]) ? true : /^n/i.test(r[c.itc]) ? false : null };
  });
}

export async function importTwoB(buf: Buffer, name: string, period: string, actor: string) {
  if (!isPeriod(period)) throw new FinError("Choose the GSTR-2B month");
  let rows: TwoB[];
  if (buf.toString("utf8", 0, 200).trimStart().startsWith("{")) {
    let j; try { j = twoBFromJson(buf.toString("utf8")); } catch { throw new FinError("This JSON file could not be read"); }
    if (j.period && j.period !== period) throw new FinError(`This file is the GSTR-2B of ${j.period}, not ${period}`);
    rows = j.rows;
  } else rows = (await sheets(buf)).filter((s) => s.name === "csv" || /^(b2b|b2b-cdnr|cdnr|sheet1)$/i.test(s.name.trim())).flatMap((s) => twoBFromGrid(s.rows, s.name));
  // one document can have one row per rate: added up
  const m = new Map<string, TwoB>();
  for (const r of rows) { if (!r.number) continue; const k = `${r.gstin}|${r.kind}|${r.number}`, c = m.get(k); if (c) { c.taxable += r.taxable; c.cgst += r.cgst; c.sgst += r.sgst; c.igst += r.igst; } else m.set(k, { ...r }); }
  if (!m.size) throw new FinError("No supplier documents found. Upload the GSTR-2B Excel or JSON downloaded from the GST portal.");
  const db = await getDb(), T = schema.gstr2bLines;
  const imp = await startImport("gstr2b", name, buf, rows.length, period, actor);
  await db.transaction(async (tx) => {
    await tx.insert(schema.finImports).values({ ...imp, added: m.size });
    // the portal's file is the full statement of the month: it replaces an earlier download, and bills matched only by
    // that earlier file have to be matched again
    const old = (await tx.select({ b: T.billId }).from(T).where(eq(T.period, period))).map((x) => x.b).filter((x): x is string => !!x);
    if (old.length) await tx.update(schema.courierBills).set({ gstr2bStatus: "not_checked" }).where(inArray(schema.courierBills.id, old));
    await tx.delete(T).where(eq(T.period, period));
    const v = [...m.values()].map((r) => ({ id: newId("g2b"), importId: imp.id, period, supplierGstin: r.gstin, supplierName: r.name || null, kind: r.kind, number: r.number, docDate: r.date, taxablePaise: r.taxable, cgstPaise: r.cgst, sgstPaise: r.sgst, igstPaise: r.igst, itcAvailable: r.itc }));
    for (let i = 0; i < v.length; i += 500) await tx.insert(T).values(v.slice(i, i + 500));
  });
  await audit({ actorUserId: actor, actorKind: "staff", action: "gst.gstr2b_import", details: { period, documents: m.size, file: name.slice(0, 80) } });
  return { documents: m.size, ...(await matchTwoB(period)) };
}

/** Document number without spaces, dashes and leading zeros: "INV-0012" = "inv/12". */
export const docKey = (n: string) => n.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean).map((p) => p.replace(/^([A-Z]*)0+(?=\d)/, "$1")).join("");
const NEAR = 100; // ₹1 rounding between the supplier's return and the bill
type Bill = typeof schema.courierBills.$inferSelect;
type Row2 = Pick<typeof schema.gstr2bLines.$inferSelect, "supplierGstin" | "kind" | "number" | "taxablePaise" | "cgstPaise" | "sgstPaise" | "igstPaise" | "itcAvailable">;
/** Pure: how one GSTR-2B row relates to the bills in our books. */
export function compareTwoB(r: Row2, bills: Bill[]): { status: string; bill?: Bill; note?: string } {
  const tax = r.cgstPaise + r.sgstPaise + r.igstPaise, btax = (b: Bill) => b.cgstPaise + b.sgstPaise + b.utgstPaise + b.igstPaise;
  const same = (b: Bill) => Math.abs(b.taxablePaise - r.taxablePaise) <= NEAR && Math.abs(btax(b) - tax) <= NEAR;
  const pool = bills.filter((b) => b.kind === r.kind), num = pool.filter((b) => docKey(b.number) === docKey(r.number));
  const own = num.filter((b) => b.supplierGstin === r.supplierGstin);
  if (own.length > 1) return { status: "duplicate", bill: own[0], note: `${own.length} bills with this number in the books` };
  if (own.length) {
    const b = own[0];
    if (!same(b)) return { status: "tax_mismatch", bill: b, note: `Books: taxable ${b.taxablePaise / 100}, GST ${btax(b) / 100}` };
    return r.itcAvailable === false ? { status: "itc_exception", bill: b, note: "The portal says ITC is not available on this document" } : { status: "matched", bill: b };
  }
  const other = num.find(same);
  if (other) return { status: "wrong_gstin", bill: other, note: `Books have GSTIN ${other.supplierGstin ?? "missing"}` };
  const amount = pool.find((b) => b.supplierGstin === r.supplierGstin && same(b));
  if (amount) return { status: "number_mismatch", bill: amount, note: `Books have number ${amount.number}` };
  return { status: "missing_in_books" };
}
export const TWOB_LABEL: Record<string, string> = { matched: "Matched", tax_mismatch: "Tax amount differs", number_mismatch: "Invoice number differs", wrong_gstin: "Wrong GSTIN", duplicate: "Duplicate", missing_in_books: "Missing in our books", itc_exception: "ITC not available", missing_in_2b: "Supplier has not reported it" };

export async function matchTwoB(period: string) {
  const db = await getDb(), T = schema.gstr2bLines, B = schema.courierBills;
  const rows = await db.select().from(T).where(eq(T.period, period));
  if (!rows.length) return { matched: 0, exceptions: 0, missingIn2b: 0 };
  const { from, to } = periodRange(period);
  const bills = await db.select().from(B);
  const used = new Set<string>();
  let matched = 0;
  for (const r of rows) {
    const c = compareTwoB(r, bills.filter((b) => !used.has(b.id) || docKey(b.number) === docKey(r.number)));
    if (c.bill) used.add(c.bill.id);
    if (c.status === "matched") matched++;
    await db.update(T).set({ status: c.status, billId: c.bill?.id ?? null, note: c.note ?? null }).where(eq(T.id, r.id));
    if (c.bill) await db.update(B).set({ gstr2bStatus: c.status === "matched" ? "matched" : "mismatch" }).where(eq(B.id, c.bill.id));
  }
  // bills of this month which no GSTR-2B contains
  const missing = bills.filter((b) => !used.has(b.id) && b.gstr2bStatus !== "matched" && b.docDate >= from && b.docDate <= to);
  if (missing.length) await db.update(B).set({ gstr2bStatus: "missing_in_2b" }).where(inArray(B.id, missing.map((b) => b.id)));
  return { matched, exceptions: rows.length - matched, missingIn2b: missing.length };
}
export async function twoBReport(period: string) {
  const db = await getDb(), T = schema.gstr2bLines, B = schema.courierBills, { from, to } = periodRange(period);
  const [rows, missing, imports] = await Promise.all([
    db.select().from(T).where(eq(T.period, period)),
    db.select().from(B).where(and(gte(B.docDate, from), lte(B.docDate, to), inArray(B.gstr2bStatus, ["missing_in_2b", "not_checked"]))),
    db.select().from(schema.finImports).where(and(eq(schema.finImports.kind, "gstr2b"), eq(schema.finImports.period, period))),
  ]);
  return { imported: rows.length > 0, rows, missing: rows.length ? missing : [], imports };
}

// ---------------- bank ----------------
export type BankRow = { date: Date; narration: string; reference: string | null; amount: number; balance: number | null };
export function bankFromGrid(rows: string[][]): BankRow[] {
  const has = (r: string[], re: RegExp) => r.findIndex((c) => re.test(c.trim()));
  const DATE = /^(txn|transaction|tran|value|post(ing)?)?\s*date$/i, NARR = /narration|description|particulars|remarks|details/i, DR = /withdrawal|debit|^dr\b|paid out/i, CR = /deposit|credit|^cr\b|paid in/i, AMT = /^(transaction\s*)?amount/i;
  const h = rows.findIndex((r) => has(r, DATE) >= 0 && has(r, NARR) >= 0 && (has(r, AMT) >= 0 || (has(r, DR) >= 0 && has(r, CR) >= 0)));
  if (h < 0) return [];
  const H = rows[h], c = { d: has(H, DATE), n: has(H, NARR), ref: has(H, /ref|utr|chq|cheque/i), dr: has(H, DR), cr: has(H, CR), a: has(H, AMT), t: has(H, /^(dr\s*\/\s*cr|cr\s*\/\s*dr|type)$/i), b: has(H, /balance/i) };
  const out: BankRow[] = [];
  for (const r of rows.slice(h + 1)) {
    const date = parseDay(r[c.d] ?? ""); if (!date) continue;
    const split = c.dr >= 0 && c.cr >= 0 && c.dr !== c.cr && c.a < 0;
    const amount = split ? P(r[c.cr] || "0") - Math.abs(P(r[c.dr] || "0")) : c.t >= 0 && /^d/i.test((r[c.t] ?? "").trim()) ? -Math.abs(P(r[c.a])) : P(r[c.a]);
    if (!amount) continue;
    const bal = c.b >= 0 ? rupeesToPaise((r[c.b] ?? "").replace(/\s*(cr|dr)\.?$/i, "")) : NaN;
    out.push({ date, narration: (r[c.n] ?? "").trim().slice(0, 300), reference: c.ref >= 0 ? (r[c.ref] ?? "").trim() || null : null, amount, balance: Number.isFinite(bal) ? bal : null });
  }
  return out;
}

export async function importBank(buf: Buffer, name: string, account: string, actor: string) {
  const rows = (await sheets(buf)).flatMap((s) => bankFromGrid(s.rows));
  if (!rows.length) throw new FinError("No bank rows found. The file needs Date, Narration and Debit / Credit (or Amount) columns, as Excel (.xlsx) or CSV.");
  const db = await getDb(), B = schema.bankLines;
  const imp = await startImport("bank", name, buf, rows.length, null, actor);
  // identical rows inside one statement are counted, so two equal payments stay two; the same row in an overlapping file is skipped
  const seen = new Map<string, number>();
  const v = rows.map((r) => {
    const base = [account, istYmd(r.date), r.narration, r.reference ?? "", r.amount, r.balance ?? ""].join("|"), n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { id: newId("bnk"), importId: imp.id, account, txnDate: r.date, narration: r.narration, reference: r.reference, amountPaise: r.amount, balancePaise: r.balance, rowHash: sha(`${base}|${n}`) };
  });
  let added = 0;
  await db.transaction(async (tx) => {
    await tx.insert(schema.finImports).values(imp);
    for (let i = 0; i < v.length; i += 500) added += (await tx.insert(B).values(v.slice(i, i + 500)).onConflictDoNothing().returning({ id: B.id })).length;
    await tx.update(schema.finImports).set({ added }).where(eq(schema.finImports.id, imp.id));
  });
  await audit({ actorUserId: actor, actorKind: "staff", action: "finance.bank_import", details: { account, rows: rows.length, added, file: name.slice(0, 80) } });
  return { rows: rows.length, added, ...(await matchBank()) };
}

export type BankSource = { type: "recharge" | "courier_cod" | "cod_payout" | "supplier_payment"; ids: string[]; ref: string; amount: number; label: string };
/** Everything the platform expects to see in the bank, with the reference that should be on the statement. */
export async function bankSources(): Promise<BankSource[]> {
  const db = await getDb(), out: BankSource[] = [];
  const names = new Map((await db.select({ id: schema.orgs.id, n: schema.orgs.businessName }).from(schema.orgs)).map((o) => [o.id, o.n]));
  for (const r of await db.select().from(schema.recharges).where(and(eq(schema.recharges.method, "manual"), eq(schema.recharges.status, "credited")))) out.push({ type: "recharge", ids: [r.id], ref: r.utr ?? "", amount: r.payablePaise ?? r.amountPaise, label: `Recharge ${r.requestNumber ?? ""} ${names.get(r.orgId) ?? ""}` });
  const cod = new Map<string, BankSource>();
  for (const r of await db.select().from(schema.codReceipts)) { const k = r.utr ?? ""; if (!k) continue; const s = cod.get(k) ?? { type: "courier_cod" as const, ids: [], ref: k, amount: 0, label: "COD from courier" }; s.ids.push(r.id); s.amount += r.amountPaise; cod.set(k, s); }
  out.push(...[...cod.values()].map((s) => ({ ...s, label: `COD from courier, ${s.ids.length} AWB(s)` })));
  // one bank transfer can pay several customers' payouts under one reference
  const pay = new Map<string, BankSource>();
  for (const r of await db.select().from(schema.codRemittances).where(eq(schema.codRemittances.status, "paid"))) { const k = r.reference || r.id; const s = pay.get(k) ?? { type: "cod_payout" as const, ids: [], ref: r.reference ?? "", amount: 0, label: "" }; s.ids.push(r.id); s.amount -= r.netPaise; s.label = s.label ? `COD payouts, ${s.ids.length} customers` : `COD payout ${names.get(r.orgId) ?? ""}`; pay.set(k, s); }
  out.push(...pay.values());
  for (const r of await db.select().from(schema.courierPayments)) out.push({ type: "supplier_payment", ids: [r.id], ref: r.reference, amount: -r.amountPaise, label: `Paid ${r.supplierName}` });
  return out.filter((s) => s.amount !== 0);
}
const flat = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Pure: the source whose reference is written on the bank row. Reference + amount = matched; reference only = to check. */
export function findSource(line: { narration: string; reference: string | null; amountPaise: number }, sources: BankSource[]): { s: BankSource; exact: boolean } | null {
  const t = flat(`${line.narration}|`) + "|" + flat(line.reference ?? "");
  const hits = sources.filter((s) => flat(s.ref).length >= 6 && t.includes(flat(s.ref)) && Math.sign(s.amount) === Math.sign(line.amountPaise));
  const exact = hits.find((s) => s.amount === line.amountPaise);
  return exact ? { s: exact, exact: true } : hits.length === 1 ? { s: hits[0], exact: false } : null;
}
export async function matchBank() {
  const db = await getDb(), B = schema.bankLines;
  const all = await db.select().from(B), sources = await bankSources();
  const taken = new Set(all.filter((l) => l.status === "matched").flatMap((l) => (l.matchIds as string[]).map((i) => `${l.matchType}:${i}`)));
  let matched = 0, check = 0;
  for (const l of all.filter((x) => ["unmatched", "suggested", "duplicate"].includes(x.status)).sort((a, b) => +a.txnDate - +b.txnDate)) {
    const hit = findSource(l, sources);
    const set = !hit ? { status: "unmatched", matchType: null, matchIds: [] as string[], differencePaise: 0, note: /razorpay|cashfree|phonepe|payu|paytm/i.test(l.narration) && l.amountPaise > 0 ? "Looks like a payment gateway settlement: enter the gross amount" : null }
      : hit.s.ids.some((i) => taken.has(`${hit.s.type}:${i}`)) ? { status: "duplicate", matchType: hit.s.type, matchIds: hit.s.ids, differencePaise: 0, note: `Second bank row for the same reference: ${hit.s.label}` }
        : hit.exact ? { status: "matched", matchType: hit.s.type, matchIds: hit.s.ids, differencePaise: 0, note: hit.s.label } : { status: "suggested", matchType: hit.s.type, matchIds: hit.s.ids, differencePaise: hit.s.amount - l.amountPaise, note: `${hit.s.label}: amount differs` };
    if (set.status === "matched") { matched++; for (const i of hit!.s.ids) taken.add(`${hit!.s.type}:${i}`); } else if (set.status !== "unmatched") check++;
    if (set.status !== l.status || set.note !== l.note || set.differencePaise !== l.differencePaise) await db.update(B).set({ ...set, matchedAt: set.status === "matched" ? new Date() : null }).where(eq(B.id, l.id));
  }
  return { matched, check };
}

/** Staff decision on one bank row. A gateway settlement needs the gross amount customers paid; the rest is the gateway's charge. */
export async function resolveBank(actor: string, id: string, a: { action: "accept" | "settlement" | "ignore" | "reopen"; grossPaise?: number; note?: string }) {
  const db = await getDb(), B = schema.bankLines;
  const [l] = await db.select().from(B).where(eq(B.id, id));
  if (!l) throw new FinError("Bank row not found");
  const by = { matchedBy: actor, matchedAt: new Date() };
  if (a.action === "accept") {
    if (l.status !== "suggested" || !a.note) throw new FinError("Only a suggested match can be accepted, with a note about the difference");
    await db.update(B).set({ status: "matched", note: `${l.note}. ${a.note}`, ...by }).where(eq(B.id, id));
  } else if (a.action === "settlement") {
    if (l.amountPaise <= 0 || !a.grossPaise || a.grossPaise < l.amountPaise) throw new FinError("Enter the gross amount customers paid (not less than the bank amount)");
    await db.update(B).set({ status: "matched", matchType: "settlement", matchIds: [], differencePaise: a.grossPaise - l.amountPaise, note: a.note || "Gateway settlement", ...by }).where(eq(B.id, id));
  } else if (a.action === "ignore") {
    if (!a.note) throw new FinError("Write what this bank row is");
    await db.update(B).set({ status: "ignored", matchType: null, matchIds: [], differencePaise: 0, note: a.note, ...by }).where(eq(B.id, id));
  } else await db.update(B).set({ status: "unmatched", matchType: null, matchIds: [], differencePaise: 0, note: null, matchedBy: null, matchedAt: null }).where(eq(B.id, id));
  await audit({ actorUserId: actor, actorKind: "staff", action: `finance.bank_${a.action}`, targetType: "bank_line", targetId: id, details: { amountPaise: l.amountPaise, grossPaise: a.grossPaise ?? null, note: a.note ?? null } });
}

/** Bank rows of a period and what the platform recorded in it but the bank does not show. */
export async function bankReport(from: Date, to: Date) {
  const db = await getDb(), B = schema.bankLines;
  const lines = await db.select().from(B).where(and(gte(B.txnDate, from), lte(B.txnDate, to))).orderBy(sql`${B.txnDate} desc`).limit(2000);
  const matched = new Set((await db.select({ t: B.matchType, i: B.matchIds }).from(B).where(inArray(B.status, ["matched", "suggested"]))).flatMap((x) => (x.i as string[]).map((i) => `${x.t}:${i}`)));
  const [r, c, p, s] = await Promise.all([
    db.select({ id: schema.recharges.id, at: schema.recharges.paidAt, c: schema.recharges.createdAt }).from(schema.recharges), db.select({ id: schema.codReceipts.id, at: schema.codReceipts.remittedOn, c: schema.codReceipts.createdAt }).from(schema.codReceipts),
    db.select({ id: schema.codRemittances.id, at: schema.codRemittances.paidAt, c: schema.codRemittances.createdAt }).from(schema.codRemittances), db.select({ id: schema.courierPayments.id, at: schema.courierPayments.paidAt, c: schema.courierPayments.paidAt }).from(schema.courierPayments)]);
  const when = new Map([...r, ...c, ...p, ...s].map((x) => [x.id, x.at ?? x.c]));
  const missing = (await bankSources()).filter((x) => { const d = when.get(x.ids[0]); return d && d >= from && d <= to && !x.ids.some((i) => matched.has(`${x.type}:${i}`)); }).map((x) => ({ ...x, date: when.get(x.ids[0])!, problem: flat(x.ref).length < 6 ? "No or wrong UTR" : "Not on the bank statement" }));
  return { lines, missing, inPaise: lines.reduce((t, l) => t + Math.max(0, l.amountPaise), 0), outPaise: lines.reduce((t, l) => t + Math.max(0, -l.amountPaise), 0) };
}
