import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { formatINR } from "@/lib/money";
import { gstinProblem, gstinState, isGstin, stateCodeOf, stateName, taxPeriodOf } from "@/lib/gst";
import { istYmd, periodOf, periodRange } from "@/lib/fin";
import { collectInvoiceLines, generatePeriodInvoice } from "@/server/gst/invoicing";
import { companyTax, recipientOf, snapshotFor, type DocLine } from "@/server/gst/posting";
import type { DocRow } from "@/server/gst/reports";
import { FinError, approvedChoice } from "./approvals";
import { assertOpen, numberGaps, yearNumbers } from "./periods";

/** Invoice preparation: draft → approved → issued. A draft has no number, is not in any register and can be thrown away. */
const gstBps = async () => (await (await import("@/server/quotes/service")).getSetting<number>("gst_bps", 1800)).value;
const hashOf = (lines: DocLine[]) => createHash("sha256").update(JSON.stringify(lines.map((l) => [l.key, l.taxablePaise, l.gstPaise, l.sac]).sort())).digest("hex");
const sums = (ls: DocLine[]) => ({ taxablePaise: ls.reduce((t, l) => t + l.taxablePaise, 0), gstPaise: ls.reduce((t, l) => t + l.gstPaise, 0) });

export async function createDraft(actor: string, orgId: string, from: Date, to: Date, note?: string) {
  if (from > to) throw new FinError("From must be before To");
  const { lines } = await collectInvoiceLines(orgId, from, to, await gstBps());
  if (!lines.length) throw new FinError("Nothing billable in this period (or it is already on an invoice)");
  const db = await getDb(), id = newId("drf");
  await db.insert(schema.invoiceDrafts).values({ id, orgId, periodFrom: from, periodTo: to, ...sums(lines), lines: lines.length, linesHash: hashOf(lines), note: note || null, createdBy: actor });
  await audit({ actorUserId: actor, actorKind: "staff", orgId, action: "gst.draft_create", targetType: "invoice_draft", targetId: id, details: { from: istYmd(from), to: istYmd(to), lines: lines.length } });
  return id;
}
async function draft(id: string) {
  const db = await getDb();
  const [d] = await db.select().from(schema.invoiceDrafts).where(eq(schema.invoiceDrafts.id, id));
  if (!d) throw new FinError("Draft not found");
  return d;
}
/** The draft as a PDF marked DRAFT, built from the charges as they are now. */
export async function draftPdf(id: string) {
  const d = await draft(id), { lines } = await collectInvoiceLines(d.orgId, d.periodFrom, d.periodTo, await gstBps());
  const now = new Date(), snap = await snapshotFor(d.orgId, lines, now), s = sums(lines), f = snap.fields;
  const doc = { id: d.id, orgId: d.orgId, kind: "invoice", number: "DRAFT", docDate: now, periodFrom: d.periodFrom, periodTo: d.periodTo, ...s, totalPaise: s.taxablePaise + s.gstPaise, lines: snap.lines, reason: null, refId: null, supplierName: null, supplierAddress: null, source: "system", ...f, originalNumber: null,
    tax: { ...f, taxPeriod: f.taxPeriod, derived: false } } as unknown as DocRow;
  return (await import("@/server/gst/pdf")).documentPdf(doc, await companyTax(), { draft: true });
}
export async function moveDraft(actor: string, id: string, step: "approve" | "reject" | "issue") {
  const d = await draft(id), db = await getDb(), T = schema.invoiceDrafts;
  if (step === "reject") {
    if (!["draft", "approved"].includes(d.status)) throw new FinError(`This draft is already ${d.status}`);
    await db.update(T).set({ status: "rejected" }).where(eq(T.id, id));
  } else {
    const { lines } = await collectInvoiceLines(d.orgId, d.periodFrom, d.periodTo, await gstBps());
    if (step === "approve") {
      if (d.status !== "draft") throw new FinError(`This draft is already ${d.status}`);
      if (!lines.length) throw new FinError("These charges are on an invoice now");
      await db.update(T).set({ status: "approved", approvedBy: actor, approvedAt: new Date(), ...sums(lines), lines: lines.length, linesHash: hashOf(lines) }).where(eq(T.id, id));
    } else {
      if (d.status !== "approved") throw new FinError("Approve the draft first");
      if (hashOf(lines) !== d.linesHash) { await db.update(T).set({ status: "draft", approvedBy: null, approvedAt: null }).where(eq(T.id, id)); throw new FinError("Charges changed after the approval. Check the draft again and approve it."); }
      const r = await generatePeriodInvoice(d.orgId, d.periodFrom, d.periodTo, { actor });
      if (!r.ok) throw new FinError(r.reason === "overlap" ? "An invoice already covers part of this period" : "Nothing billable in this period");
      await db.update(T).set({ status: "issued", docId: r.id }).where(eq(T.id, id));
      await announce(d.orgId, r.id, r.number);
      await audit({ actorUserId: actor, actorKind: "staff", orgId: d.orgId, action: "gst.draft_issue", targetType: "billing_document", targetId: r.id, details: { number: r.number } });
      return `Invoice ${[r.number, ...r.also.map((x) => x.number)].join(", ")} issued`;
    }
  }
  await audit({ actorUserId: actor, actorKind: "staff", orgId: d.orgId, action: `gst.draft_${step}`, targetType: "invoice_draft", targetId: id });
  return step === "approve" ? "Draft approved" : "Draft rejected";
}
/** Portal bell and e-mail for an issued invoice. */
export async function announce(orgId: string, docId: string, number: string) {
  const db = await getDb();
  await db.insert(schema.inAppAlerts).values({ id: `al_doc_${docId}`, orgId, kind: "billing", title: `Tax invoice ${number} issued`, href: `/portal/billing/document/${docId}/` }).onConflictDoNothing();
  await (await import("@/server/jobs/runner")).enqueue("billing.invoice_email", { docId }, { dedupeKey: `billing.invoice_email:${docId}` });
}

/**
 * An invoice issued outside the platform (older months, another software). The original file is stored and served as it
 * is; the platform never makes a new, back-dated one. It joins the sales register once, and the customer sees it after "Publish".
 */
export async function addExternal(actor: string, a: { orgId: string; kind: "invoice" | "credit_note" | "debit_note"; number: string; docDate: string; from?: string; to?: string; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; gstin?: string; name?: string; pos?: string; sac?: string; reason?: string; originalNumber?: string }, file: Buffer) {
  if (file.subarray(0, 5).toString() !== "%PDF-") throw new FinError("Attach the original document as PDF");
  if (!(await approvedChoice("historical_migration"))) throw new FinError("Record the CA's approval for earlier months first (CA approvals)");
  const number = a.number.trim(), db = await getDb(), D = schema.billingDocuments;
  const problem = gstinProblem(a.gstin); if (problem) throw new FinError(problem);
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, a.orgId));
  if (!org) throw new FinError("Customer not found");
  const docDate = new Date(`${a.docDate}T12:00:00+05:30`);
  if (docDate > new Date()) throw new FinError("The document date is in the future");
  await assertOpen(docDate);
  const gst = a.cgstPaise + a.sgstPaise + a.igstPaise;
  if (a.igstPaise && (a.cgstPaise || a.sgstPaise)) throw new FinError("A document has either IGST, or CGST and SGST");
  if (Math.abs(a.cgstPaise - a.sgstPaise) > 1) throw new FinError("CGST and SGST must be equal");
  const sha = createHash("sha256").update(file).digest("hex");
  const [dup] = await db.select({ n: D.number }).from(D).where(or(sql`lower(${D.number}) = ${number.toLowerCase()}`, eq(D.fileSha256, sha)));
  if (dup) throw new FinError(`Already in the sales register: ${dup.n}`);
  const from = a.from ? new Date(`${a.from}T00:00:00+05:30`) : null, to = a.to ? new Date(`${a.to}T23:59:59.999+05:30`) : null;
  if (a.kind === "invoice" && from && to) {
    const [o] = await db.select({ n: D.number }).from(D).where(and(eq(D.orgId, a.orgId), eq(D.kind, "invoice"), isNull(D.issuerFranchiseId), lte(D.periodFrom, to), gte(D.periodTo, from)));
    if (o) throw new FinError(`Invoice ${o.n} already covers part of this period`);
  }
  const [orig] = a.originalNumber ? await db.select({ id: D.id }).from(D).where(and(eq(D.orgId, a.orgId), eq(D.number, a.originalNumber.trim()))) : [];
  if (a.kind !== "invoice" && !orig) throw new FinError("Give the number of the original invoice (add that invoice first)");
  const co = await companyTax(), r = recipientOf(org), gstin = a.gstin ? a.gstin.trim().toUpperCase() : null, posCode = gstinState(gstin) ?? stateCodeOf(a.pos) ?? r.state;
  if (posCode && co.state && (posCode === co.state) !== (a.igstPaise === 0) && gst) throw new FinError(`Place of supply ${stateName(posCode)} does not go with ${a.igstPaise ? "IGST" : "CGST + SGST"}`);
  const { newKey, putPrivate } = await import("@/server/storage");
  const fileKey = newKey("external-invoices", "pdf"); await putPrivate(fileKey, file);
  const id = newId("doc"), rate = a.taxablePaise ? Math.round((gst * 10_000) / a.taxablePaise) : 0, rateBps = [0, 500, 1200, 1800, 2800, 4000].find((x) => Math.abs(x - rate) <= 5) ?? null;
  const line: DocLine = { key: `ext:${id}`, description: a.reason || `As per original document ${number}`, service: "other", chargeType: "non_shipment", taxablePaise: a.taxablePaise, gstPaise: gst, cgstPaise: a.cgstPaise, sgstPaise: a.sgstPaise, utgstPaise: 0, igstPaise: a.igstPaise, sac: a.sac || co.sac, ...(rateBps != null ? { rateBps } : {}) };
  await db.insert(D).values({ id, orgId: a.orgId, kind: a.kind, number, docDate, periodFrom: from, periodTo: to, taxablePaise: a.taxablePaise, gstPaise: gst, totalPaise: a.taxablePaise + gst, reason: a.reason || null, refType: "external", refId: null, lines: [line], createdBy: actor, originalDocId: orig?.id ?? null,
    source: "external", fileKey, fileSha256: sha, supplierGstin: isGstin(co.gstin) ? co.gstin : null, supplierState: co.state, recipientName: a.name || r.name, recipientGstin: gstin, recipientAddress: r.address, recipientState: gstinState(gstin) ?? r.state, placeOfSupply: posCode, sac: a.sac || co.sac, rateBps,
    cgstPaise: a.cgstPaise, sgstPaise: a.sgstPaise, utgstPaise: 0, igstPaise: a.igstPaise, taxPeriod: taxPeriodOf(docDate), taxSnapshotAt: new Date() });
  await audit({ actorUserId: actor, actorKind: "staff", orgId: a.orgId, action: "gst.external_document", targetType: "billing_document", targetId: id, details: { number, total: a.taxablePaise + gst } });
  return { id, number };
}
export async function publishExternal(actor: string, id: string) {
  const db = await getDb(), D = schema.billingDocuments;
  const [d] = await db.update(D).set({ publishedAt: new Date() }).where(and(eq(D.id, id), eq(D.source, "external"), isNull(D.publishedAt))).returning();
  if (!d) throw new FinError("Only an uploaded document that is not published yet can be published");
  if (d.orgId) await db.insert(schema.inAppAlerts).values({ id: `al_doc_${id}`, orgId: d.orgId, kind: "billing", title: `${d.kind === "invoice" ? "Tax invoice" : d.kind === "credit_note" ? "Credit note" : "Debit note"} ${d.number} is available`, href: `/portal/billing/document/${id}/` }).onConflictDoNothing();
  await audit({ actorUserId: actor, actorKind: "staff", orgId: d.orgId, action: "gst.external_publish", targetType: "billing_document", targetId: id, details: { number: d.number } });
  return d.number;
}

/** E-invoice: the reply of an authorised Invoice Registration Portal, typed in from its JSON. The platform never makes an IRN or QR itself. */
export async function recordIrn(actor: string, id: string, a: { irn: string; ackNo: string; ackAt: string; qr: string }) {
  if (!/^[a-f0-9]{64}$/i.test(a.irn)) throw new FinError("An IRN has 64 characters (0-9, a-f)");
  if (!/^\d{10,20}$/.test(a.ackNo)) throw new FinError("The acknowledgement number has only digits");
  const db = await getDb(), D = schema.billingDocuments;
  const [d] = await db.update(D).set({ irn: a.irn.toLowerCase(), irnAckNo: a.ackNo, irnAckAt: new Date(`${a.ackAt}T12:00:00+05:30`), irnQr: a.qr }).where(and(eq(D.id, id), isNull(D.irn), sql`${D.recipientGstin} is not null`)).returning({ n: D.number });
  if (!d) throw new FinError("This document already has an IRN, or the customer has no GSTIN (e-invoices are for registered customers)");
  await audit({ actorUserId: actor, actorKind: "staff", action: "gst.irn_record", targetType: "billing_document", targetId: id, details: { number: d.n, irn: a.irn } });
  return d.n;
}

export async function invoiceList(f: { from: Date; to: Date; q?: string; kind?: string; source?: string }) {
  const db = await getDb(), D = schema.billingDocuments, q = f.q?.trim().replace(/[%_]/g, "").slice(0, 60);
  const docs = await db.select({ d: D, customer: schema.orgs.businessName }).from(D).leftJoin(schema.orgs, eq(schema.orgs.id, D.orgId)).where(and(gte(D.docDate, f.from), lte(D.docDate, f.to), isNull(D.issuerFranchiseId),
    f.kind ? eq(D.kind, f.kind) : undefined, f.source ? eq(D.source, f.source) : undefined, q ? or(sql`${D.number} ilike ${`%${q}%`}`, sql`${schema.orgs.businessName} ilike ${`%${q}%`}`, sql`${D.recipientGstin} ilike ${`%${q}%`}`) : undefined)).orderBy(desc(D.docDate)).limit(500);
  const drafts = await db.select({ d: schema.invoiceDrafts, customer: schema.orgs.businessName }).from(schema.invoiceDrafts).innerJoin(schema.orgs, eq(schema.orgs.id, schema.invoiceDrafts.orgId)).where(or(eq(schema.invoiceDrafts.status, "draft"), eq(schema.invoiceDrafts.status, "approved"))).orderBy(desc(schema.invoiceDrafts.createdAt)).limit(200);
  return { docs, drafts };
}

/** Customers whose charges of a month are not on any invoice (the "pending invoices" list). */
export async function pendingInvoices(period: string) {
  const { from, to } = periodRange(period), { candidates } = await import("@/server/gst/monthly"), bps = await gstBps(), db = await getDb();
  const out: Array<{ orgId: string; name: string; lines: number; taxablePaise: number; gstPaise: number }> = [];
  for (const orgId of await candidates(from, to)) {
    const { lines } = await collectInvoiceLines(orgId, from, to, bps); if (!lines.length) continue;
    const [o] = await db.select({ n: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
    out.push({ orgId, name: o?.n ?? orgId, lines: lines.length, ...sums(lines) });
  }
  return out.sort((a, b) => b.taxablePaise - a.taxablePaise);
}

/** Read-only check of one earlier month, for the CA's decision. Changes nothing and issues nothing. */
export async function historyPreview(period: string) {
  const { from, to } = periodRange(period), db = await getDb(), D = schema.billingDocuments;
  const docs = await db.select().from(D).where(and(gte(D.docDate, from), lte(D.docDate, to), isNull(D.issuerFranchiseId)));
  const pending = await pendingInvoices(period), { configOn, chargedBps, serviceConfigs } = await import("./tax"), cfg = await serviceConfigs();
  const [filing] = await db.select().from(schema.gstFilings).where(and(eq(schema.gstFilings.returnType, "GSTR-1"), eq(schema.gstFilings.period, period)));
  // the series runs through the whole year: a month alone would call every earlier number missing. Only gaps that
  // first show in this month are reported here.
  const g = numberGaps(await yearNumbers(to)), before = periodOf(from).endsWith("-04") ? { missing: [], repeated: [] } as ReturnType<typeof numberGaps> : numberGaps(await yearNumbers(new Date(+from - 1)));
  g.missing = g.missing.filter((n) => !before.missing.includes(n)); g.repeated = g.repeated.filter((n) => !before.repeated.includes(n));
  const cod = new Map((await db.select({ id: schema.shipments.id, c: schema.orders.codAmountPaise }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(and(eq(schema.orders.paymentType, "cod"), gte(schema.shipments.createdAt, new Date(+from - 90 * 86400_000)), lte(schema.shipments.createdAt, to)))).map((r) => [r.id, r.c]));
  const issues: Array<{ what: string; count: number; detail: string }> = [];
  const add = (what: string, xs: string[]) => { if (xs.length) issues.push({ what, count: xs.length, detail: xs.slice(0, 8).join(", ") }); };
  add("Charges without any tax invoice", pending.map((p) => `${p.name} ${formatINR(p.taxablePaise + p.gstPaise)}`));
  add("Repeated or missing numbers", [...g.repeated, ...g.missing]);
  add("Document number longer than 16 characters", docs.filter((d) => d.number.length > 16).map((d) => d.number));
  add("No GST split stored at issue", docs.filter((d) => !d.taxSnapshotAt).map((d) => d.number));
  add("Charged at another rate than the GST rule", docs.filter((d) => ((d.lines as DocLine[] | null) ?? []).some((l) => l.rateBps != null && l.rateBps !== chargedBps(configOn(cfg, "shipping", d.docDate)))).map((d) => d.number));
  add("Line equal to a buyer's COD amount (check it is not COD billed as a sale)", docs.filter((d) => d.kind === "invoice" && ((d.lines as DocLine[] | null) ?? []).some((l) => l.shipmentId && (cod.get(l.shipmentId) ?? 0) > 0 && cod.get(l.shipmentId) === l.taxablePaise + l.gstPaise)).map((d) => d.number));
  add("Wallet deposit or recharge on a tax invoice", docs.filter((d) => ((d.lines as DocLine[] | null) ?? []).some((l) => /recharge|deposit/i.test(l.description ?? ""))).map((d) => d.number));
  return { period, documents: docs.length, taxablePaise: docs.reduce((t, d) => t + (d.kind === "credit_note" ? -1 : 1) * d.taxablePaise, 0), gstPaise: docs.reduce((t, d) => t + (d.kind === "credit_note" ? -1 : 1) * d.gstPaise, 0), filed: ["filed", "reconciled"].includes(filing?.status ?? "") ? filing!.arn : null, pending, issues };
}
