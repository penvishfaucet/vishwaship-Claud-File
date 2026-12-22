import "server-only";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { fromInclusive, placeOfSupply, splitGst } from "@/lib/gst";
import { addMonths, advanceMonth, isPeriod, periodLabel, periodRange } from "@/lib/fin";
import { outward } from "@/server/gst/admin";
import { companyTax, recipientOf } from "@/server/gst/posting";
import { FinError, approvedChoice } from "./approvals";
import { nextNumber } from "./sequence";
import { assertOpen, periodRow } from "./periods";

/**
 * Return preparation. The platform prepares figures and a workbook; the business or the CA files on the GST portal and
 * then records the ARN here. Nothing is sent to the portal, and "filed" is not possible without the ARN and its proof.
 */
export const RETURNS = ["GSTR-1", "GSTR-3B"] as const;
export type ReturnType_ = (typeof RETURNS)[number];
export const STEPS = ["draft", "verified", "ca_approved", "exported", "filed", "reconciled"] as const;
export type Filing = typeof schema.gstFilings.$inferSelect;
export type Figures = { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; documents: number; advanceTaxPaise: number; itcEligible: { cgstPaise: number; sgstPaise: number; igstPaise: number }; itcReviewPaise: number; netPaise: number };

/** Output GST, ITC approved by the CA, and the difference. ITC counts only bills marked eligible AND matched with GSTR-2B. */
export async function figures(period: string): Promise<Figures> {
  const { from, to } = periodRange(period), db = await getDb(), B = schema.courierBills;
  const o = await outward(from, to), t = o.totals;
  const bills = await db.select().from(B).where(eq(B.taxPeriod, period));
  const itc = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }; let review = 0;
  for (const b of bills) {
    const s = b.kind === "credit_note" ? -1 : 1;
    if (b.itcStatus === "eligible" && b.gstr2bStatus === "matched") { itc.cgstPaise += s * b.cgstPaise; itc.sgstPaise += s * (b.sgstPaise + b.utgstPaise); itc.igstPaise += s * b.igstPaise; }
    else if (!["ineligible", "blocked"].includes(b.itcStatus)) review += s * (b.cgstPaise + b.sgstPaise + b.utgstPaise + b.igstPaise);
  }
  const V = schema.gstVouchers;
  const v = await db.select({ k: V.kind, c: sql<string>`sum(${V.cgstPaise})`, s: sql<string>`sum(${V.sgstPaise} + ${V.utgstPaise})`, i: sql<string>`sum(${V.igstPaise})` }).from(V).where(eq(V.period, period)).groupBy(V.kind);
  const adv = (f: "c" | "s" | "i") => v.reduce((n, x) => n + (x.k === "receipt" ? 1 : -1) * Number(x[f]), 0);
  const cg = t.cgstPaise + adv("c"), sg = t.sgstPaise + t.utgstPaise + adv("s"), ig = t.igstPaise + adv("i");
  return { taxablePaise: t.taxablePaise, cgstPaise: cg, sgstPaise: sg, igstPaise: ig, documents: o.docs.length, advanceTaxPaise: adv("c") + adv("s") + adv("i"), itcEligible: itc, itcReviewPaise: review, netPaise: cg + sg + ig - itc.cgstPaise - itc.sgstPaise - itc.igstPaise };
}
export async function filings(period: string): Promise<Filing[]> {
  const db = await getDb(), F = schema.gstFilings;
  const rows = await db.select().from(F).where(eq(F.period, period));
  return RETURNS.map((r) => rows.find((x) => x.returnType === r) ?? { id: "", returnType: r, period, status: "draft", figures: null, arn: null, filedOn: null, evidenceKey: null, history: [], updatedAt: new Date() });
}
const same = (a: unknown, b: unknown) => { const k = (f: Figures) => [f.taxablePaise, f.cgstPaise, f.sgstPaise, f.igstPaise, f.documents, f.advanceTaxPaise].join(); return !!a && !!b && k(a as Figures) === k(b as Figures); };

export async function moveFiling(by: { userId: string; role: string }, type: ReturnType_, period: string, step: Exclude<(typeof STEPS)[number], "draft"> | "reopen", a: { arn?: string; filedOn?: string; evidence?: Buffer; note?: string } = {}) {
  if (!isPeriod(period)) throw new FinError("Choose a month");
  const cur = (await filings(period)).find((f) => f.returnType === type)!, db = await getDb(), F = schema.gstFilings;
  if (periodRange(period).to > new Date()) throw new FinError("The month is not over");
  const now = await figures(period);
  const set: Partial<typeof F.$inferInsert> = {};
  if (step === "reopen") {
    if (["filed", "reconciled"].includes(cur.status)) throw new FinError("A filed return cannot be reopened. Corrections go in a later return (or GSTR-1A), through credit / debit notes.");
    set.status = "draft"; set.figures = null;
  } else {
    if (STEPS.indexOf(step) !== STEPS.indexOf(cur.status as "draft") + 1) throw new FinError(`${type} of ${periodLabel(period)} is "${cur.status.replace("_", " ")}"`);
    if (step === "verified") set.figures = now;
    else if (step !== "reconciled" && !same(cur.figures, now)) throw new FinError("The figures changed after they were verified. Reopen and verify again.");
    if (step === "filed") {
      if (!/^[A-Z]{2}\d{6}[A-Z0-9]{7}$/i.test(a.arn ?? "")) throw new FinError("Enter the 15-character ARN from the GST portal");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(a.filedOn ?? "") || new Date(`${a.filedOn}T00:00:00+05:30`) > new Date()) throw new FinError("Enter the filing date");
      const { newKey, putPrivate, sniffUpload } = await import("@/server/storage");
      const kind = a.evidence ? sniffUpload(a.evidence) : null;
      if (!a.evidence || !kind) throw new FinError("Attach the filing acknowledgement (PDF, PNG or JPG)");
      set.evidenceKey = newKey("gst-filings", kind.ext); await putPrivate(set.evidenceKey, a.evidence);
      set.arn = a.arn!.toUpperCase(); set.filedOn = a.filedOn;
    }
    if (step === "reconciled" && !a.note) throw new FinError("Write what it was checked against (electronic ledgers, GSTR-2B)");
    set.status = step;
  }
  const history = [...(cur.history as unknown[]), { step, at: new Date().toISOString(), by: by.userId, role: by.role, note: a.note ?? null }];
  await db.insert(F).values({ id: newId("fil"), returnType: type, period, status: "draft", ...set, history }).onConflictDoUpdate({ target: [F.returnType, F.period], set: { ...set, history, updatedAt: new Date() } });
  await audit({ actorUserId: by.userId, actorKind: "staff", action: `gst.return_${step}`, targetType: "gst_filing", targetId: `${type}:${period}`, details: { arn: set.arn ?? null, note: a.note ?? null } });
}

/**
 * Advances (only when the CA approved "advance"): one receipt voucher per customer for the wallet money received in the
 * month and still unbilled at its end, and an adjustment for older advances used up by the month's invoices.
 * Starts with the month of the approval; money already in wallets then is a point for the CA. Safe to run again.
 */
export async function advanceVouchers(period: string) {
  const ap = await approvedChoice("wallet_advance");
  if (ap?.choice !== "advance") throw new FinError('The CA has not approved the "advance" treatment');
  const { from, to } = periodRange(period);
  if (to > new Date()) throw new FinError("The month is not over");
  if (ap.createdAt > to) throw new FinError("The approval starts in a later month");
  if ((await periodRow(period)).status !== "open") throw new FinError(`${periodLabel(period)} is already reviewed or closed`);
  await assertOpen(to);
  const db = await getDb(), V = schema.gstVouchers, E = schema.ledgerEntries, D = schema.billingDocuments, W = schema.wallets;
  const rec = new Map((await db.select({ o: W.orgId, s: sql<string>`sum(${E.amountPaise})` }).from(E).innerJoin(W, eq(W.id, E.walletId)).where(and(eq(E.kind, "recharge_credit"), gte(E.createdAt, from), lte(E.createdAt, to))).groupBy(W.orgId)).map((r) => [r.o, Number(r.s)]));
  const billed = new Map<string, number>();
  for (const d of await db.select({ o: D.orgId, t: D.totalPaise, k: D.kind, s: D.settlement }).from(D).where(and(gte(D.docDate, from), lte(D.docDate, to), inArray(D.kind, ["invoice", "debit_note"]), sql`${D.issuerFranchiseId} is null and ${D.orgId} is not null`))) billed.set(d.o!, (billed.get(d.o!) ?? 0) + d.t - ((d.s as { codPaise?: number } | null)?.codPaise ?? 0));
  const open = new Map((await db.select({ o: V.orgId, s: sql<string>`sum(case when ${V.kind} = 'receipt' then ${V.amountPaise} else -${V.amountPaise} end)` }).from(V).where(sql`${V.period} < ${period}`).groupBy(V.orgId)).map((r) => [r.o, Number(r.s)]));
  const co = await companyTax(), { configOn, chargedBps, serviceConfigs } = await import("./tax"), bps = chargedBps(configOn(await serviceConfigs(), "shipping", to));
  let receipts = 0, adjustments = 0;
  for (const orgId of new Set([...rec.keys(), ...open.keys()])) {
    const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, orgId)); if (!org) continue;
    const m = advanceMonth(open.get(orgId) ?? 0, rec.get(orgId) ?? 0, billed.get(orgId) ?? 0), r = recipientOf(org), pos = placeOfSupply({ recipientGstin: r.gstin, recipientState: r.state, supplierState: co.state });
    const row = (kind: string, amount: number) => { const x = fromInclusive(amount, bps); return { id: newId("vch"), orgId, kind, voucherDate: to, period, amountPaise: amount, taxablePaise: x.taxablePaise, ...splitGst(x.gstPaise, co.state, pos), rateBps: bps, placeOfSupply: pos, snapshot: { recipient: r, supplierGstin: co.gstin, supplier: co.legalName }, sourceKey: `${kind}:${period}:${orgId}` }; };
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`advance:${orgId}:${period}`}))`);
      if ((await tx.select({ id: V.id }).from(V).where(and(eq(V.period, period), eq(V.orgId, orgId)))).length) return;
      if (m.table11A) { await tx.insert(V).values({ ...row("receipt", m.table11A), number: await nextNumber(tx, "receipt_voucher", to) }); receipts++; }
      if (m.table11B) { await tx.insert(V).values({ ...row("adjustment", m.table11B), number: `ADJ/${period}/${orgId}` }); adjustments++; }
    });
  }
  return { receipts, adjustments };
}

/** Bills not paid 180 days after their date: the ITC taken on them has to be reversed until payment (CGST s.16(2), 2nd proviso). */
export async function itc180(now = new Date()) {
  const { billBalances } = await import("@/server/gst/courier");
  return (await billBalances(undefined, new Date("2017-07-01"), new Date(+now - 180 * 86400_000))).filter((b) => b.kind === "invoice" && b.outstandingPaise > 0 && b.itcStatus === "eligible");
}
export const lastPeriods = (n: number, now = new Date()) => Array.from({ length: n }, (_, i) => addMonths(new Date(+now + 5.5 * 3600_000).toISOString().slice(0, 7), -i));
