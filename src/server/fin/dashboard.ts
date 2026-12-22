import "server-only";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { addMonths, fyOf, istYmd, periodOf, periodRange } from "@/lib/fin";
import { alertOnce, liveState } from "./approvals";
import { balances, partyBalances, partyNames } from "./ledger";
import { figures, filings } from "./returns";

/** Net sales (invoices + debit notes − credit notes) of Vishwaship itself in a period. COD and recharges are never part of it. */
async function sales(from: Date, to: Date) {
  const D = schema.billingDocuments, db = await getDb();
  const s = sql`case when ${D.kind} = 'credit_note' then -1 else 1 end`;
  const [r] = await db.select({ taxable: sql<string>`coalesce(sum(${s} * ${D.taxablePaise}), 0)`, gst: sql<string>`coalesce(sum(${s} * ${D.gstPaise}), 0)`, gross: sql<string>`coalesce(sum(case when ${D.kind} = 'credit_note' then 0 else ${D.totalPaise} end), 0)`, notes: sql<string>`coalesce(sum(case when ${D.kind} = 'credit_note' then ${D.totalPaise} else 0 end), 0)`, n: sql<number>`(count(*) filter (where ${D.kind} = 'invoice'))::int` })
    .from(D).where(and(gte(D.docDate, from), lte(D.docDate, to), isNull(D.issuerFranchiseId)));
  return { taxablePaise: Number(r.taxable), gstPaise: Number(r.gst), grossPaise: Number(r.gross), creditNotesPaise: Number(r.notes), netPaise: Number(r.taxable) + Number(r.gst), invoices: r.n };
}
export const fyRange = (y: number) => ({ from: new Date(`${y}-04-01T00:00:00+05:30`), to: new Date(`${y + 1}-03-31T23:59:59.999+05:30`) });

export async function cards(from: Date, to: Date, now = new Date()) {
  const today = istYmd(now), month = periodOf(now), prev = periodRange(addMonths(month, -1)), fy = fyRange(fyOf(now)), db = await getDb();
  const [tdy, mon, pre, year, sel, all] = await Promise.all([
    sales(new Date(`${today}T00:00:00+05:30`), new Date(`${today}T23:59:59.999+05:30`)), sales(periodRange(month).from, periodRange(month).to), sales(prev.from, prev.to), sales(fy.from, fy.to), sales(from, to), balances(new Date(+now + 86400_000))]);
  const bal = (a: string) => all.find((x) => x.account === a)?.balancePaise ?? 0;
  const tax = (await import("@/server/gst/admin")).outward(from, to).then((o) => o.totals);
  const [purch] = await db.select({ t: sql<string>`coalesce(sum(case when ${schema.courierBills.kind} = 'credit_note' then -1 else 1 end * ${schema.courierBills.taxablePaise}), 0)` }).from(schema.courierBills).where(and(gte(schema.courierBills.docDate, from), lte(schema.courierBills.docDate, to)));
  let itc = 0, net = 0;
  for (let p = periodOf(from), i = 0; p <= periodOf(to) && i < 15; p = addMonths(p, 1), i++) { const f = await figures(p); itc += f.itcEligible.cgstPaise + f.itcEligible.sgstPaise + f.itcEligible.igstPaise; net += f.netPaise; }
  const wallets = (await partyBalances("2100")).reduce((t, x) => t + Math.max(0, -x.balancePaise), 0), dues = (await partyBalances("2100")).reduce((t, x) => t + Math.max(0, x.balancePaise), 0);
  return { today: tdy, month: mon, prev: pre, year, selected: sel, tax: await tax, purchasesPaise: Number(purch?.t ?? 0), itcPaise: itc, netGstPaise: net,
    walletPaise: wallets, walletDuesPaise: dues, depositsPaise: 0 - bal("2110"), uninvoicedPaise: 0 - bal("1100"), codPayablePaise: 0 - bal("2300"), codUnknownPaise: 0 - bal("2310"), supplierPaise: 0 - bal("2200"), gatewayPaise: bal("1010"), reviewPaise: 0 - bal("2900") };
}

const INCOME = ["4100", "4110", "4200", "4300", "4400", "4900"] as const;
/** Chart data from the books: per month revenue by service, courier and other costs, GST; plus daily sales and customers. */
export async function charts(from: Date, to: Date) {
  const db = await getDb(), J = schema.accJournals, L = schema.accLines, D = schema.billingDocuments;
  const months: string[] = []; for (let p = periodOf(from); p <= periodOf(to) && months.length < 24; p = addMonths(p, 1)) months.push(p);
  const rows = await db.select({ p: J.period, a: L.account, b: sql<string>`sum(${L.creditPaise} - ${L.debitPaise})` }).from(L).innerJoin(J, eq(J.id, L.journalId)).where(inArray(J.period, months.length ? months : ["-"])).groupBy(J.period, L.account);
  const v = (p: string, a: string) => Number(rows.find((r) => r.p === p && r.a === a)?.b ?? 0);
  const monthly = months.map((p) => {
    const revenue = INCOME.reduce((t, a) => t + v(p, a), 0), courier = 0 - v(p, "5100"), other = 0 - (v(p, "5200") + v(p, "5210") + v(p, "5300") + v(p, "5400") + v(p, "5500"));
    return { period: p, revenue, courier, other, margin: revenue - courier, gst: v(p, "2410") + v(p, "2420") + v(p, "2430"), service: Object.fromEntries(INCOME.map((a) => [a, v(p, a)])) as Record<(typeof INCOME)[number], number> };
  });
  const s = sql`case when ${D.kind} = 'credit_note' then -1 else 1 end`, own = and(gte(D.docDate, from), lte(D.docDate, to), isNull(D.issuerFranchiseId));
  const day = sql<string>`to_char(${D.docDate} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;
  const daily = await db.select({ day, amount: sql<string>`sum(${s} * ${D.taxablePaise})` }).from(D).where(own).groupBy(day).orderBy(day);
  const cust = await db.select({ id: D.orgId, name: sql<string>`max(coalesce(${schema.orgs.businessName}, ${D.recipientName}))`, amount: sql<string>`sum(${s} * ${D.taxablePaise})` }).from(D).leftJoin(schema.orgs, eq(schema.orgs.id, D.orgId)).where(own).groupBy(D.orgId).orderBy(sql`sum(${s} * ${D.taxablePaise}) desc`).limit(10);
  return { monthly, daily: daily.map((d) => ({ day: d.day, amount: Number(d.amount) })), customers: cust.map((c) => ({ ...c, amount: Number(c.amount) })) };
}

/**
 * COD control per customer: opening + received from couriers − paid out − fees and dues taken from the payout ± corrections
 * = closing. A minus closing means Vishwaship paid before the courier did (Early COD), or a receipt is not entered yet.
 */
export async function codControl(from: Date, to: Date) {
  const db = await getDb(), J = schema.accJournals, L = schema.accLines, R = schema.codRemittances;
  const before = sql`${J.entryDate} < ${from.toISOString()}`, amt = sql`(${L.creditPaise} - ${L.debitPaise})`;
  const rows = await db.select({ party: L.party, open: sql<string>`coalesce(sum(${amt}) filter (where ${before}), 0)`, received: sql<string>`coalesce(sum(${amt}) filter (where not ${before} and ${J.sourceType} = 'cod_receipt'), 0)`, paid: sql<string>`coalesce(sum(${amt}) filter (where not ${before} and ${J.sourceType} = 'cod_payout'), 0)`, dues: sql<string>`coalesce(sum(${amt}) filter (where not ${before} and ${J.sourceType} = 'wallet'), 0)`, close: sql<string>`sum(${amt})` })
    .from(L).innerJoin(J, eq(J.id, L.journalId)).where(and(eq(L.account, "2300"), sql`${J.entryDate} <= ${to.toISOString()}`)).groupBy(L.party);
  const name = await partyNames();
  const fees = new Map((await db.select({ o: R.orgId, f: sql<string>`sum(${R.deductionsPaise} - ${R.walletOffsetPaise})` }).from(R).where(and(eq(R.status, "paid"), gte(R.paidAt, from), lte(R.paidAt, to))).groupBy(R.orgId)).map((r) => [`org:${r.o}`, Number(r.f)]));
  const control = rows.map((r) => { const n = (x: string) => Number(x), f = fees.get(r.party ?? "") ?? 0; return { party: r.party, name: name(r.party), openingPaise: n(r.open), receivedPaise: n(r.received), remittedPaise: 0 - n(r.paid) - f, feesPaise: f, duesPaise: 0 - n(r.dues), correctionsPaise: n(r.close) - n(r.open) - n(r.received) - n(r.paid) - n(r.dues), closingPaise: n(r.close) }; }).sort((a, b) => b.closingPaise - a.closingPaise);
  const C = schema.codReceipts, I = schema.codRemittanceItems;
  const problems = await db.select().from(C).where(inArray(C.status, ["short", "excess", "unknown_awb"])).limit(300);
  // money received, buyer's order known, but not in any payout yet; and AWBs in two paid payouts
  const waiting = await db.select({ awb: C.awb, orgId: C.orgId, amount: C.amountPaise, on: C.remittedOn, utr: C.utr }).from(C).where(and(inArray(C.status, ["matched", "accepted"]), sql`not exists (select 1 from ${I} i join ${R} r on r.id = i.remittance_id where i.shipment_id = ${C.shipmentId} and r.status <> 'cancelled')`)).limit(500);
  const twice = await db.select({ shipmentId: I.shipmentId, n: sql<number>`count(*)::int`, awb: sql<string>`max(${schema.shipments.awb})` }).from(I).innerJoin(R, eq(R.id, I.remittanceId)).innerJoin(schema.shipments, eq(schema.shipments.id, I.shipmentId)).where(sql`${R.status} <> 'cancelled'`).groupBy(I.shipmentId).having(sql`count(*) > 1`).limit(100);
  const badUtr = await db.select({ id: R.id, orgId: R.orgId, ref: R.reference, net: R.netPaise, at: R.paidAt }).from(R).where(and(eq(R.status, "paid"), sql`length(regexp_replace(coalesce(${R.reference}, ''), '[^A-Za-z0-9]', '', 'g')) < 6`)).limit(100);
  return { control, problems, waiting: waiting.map((w) => ({ ...w, name: name(`org:${w.orgId}`) })), twice, badUtr: badUtr.map((b) => ({ ...b, name: name(`org:${b.orgId}`) })) };
}

/** Once a day: post the books and remind staff and customers. Each reminder is sent once (fixed ids). */
export async function dailyFinance(now = new Date()) {
  const { syncLedger } = await import("./ledger"), { dueDates } = await import("@/lib/fin"), db = await getDb();
  await syncLedger();
  const day = istYmd(now), prev = addMonths(periodOf(now), -1), dom = Number(day.slice(8)), base = "/admin/gst-accounts/";
  const due = dueDates(prev), left = (d: string) => Math.round((+new Date(`${d}T00:00:00+05:30`) - +new Date(`${day}T00:00:00+05:30`)) / 86400_000);
  for (const f of await filings(prev)) { const d = due[f.returnType as "GSTR-1"], n = left(d); if (!["filed", "reconciled"].includes(f.status) && n <= 5) await alertOnce(`due:${f.returnType}:${prev}:${n < 0 ? "late" : n}`, n < 0 ? `${f.returnType} of ${prev} was due on ${d} and has no ARN here` : `${f.returnType} of ${prev} is due on ${d} (${n} day${n === 1 ? "" : "s"} left)`, `${base}?tab=returns&period=${prev}`); }
  const B = schema.courierBills, K = schema.bankLines, T = schema.gstr2bLines;
  if (dom >= 5) {
    if (!(await db.select({ id: B.id }).from(B).where(eq(B.taxPeriod, prev)).limit(1)).length) await alertOnce(`bills:${prev}`, `No courier bill entered for ${prev}: its input GST cannot be claimed without it`, "/admin/finance-gst/?tab=purchases");
    const [k] = await db.select({ n: sql<number>`count(*)::int` }).from(K).where(inArray(K.status, ["unmatched", "suggested", "duplicate"])); if (k.n) await alertOnce(`bank:${prev}`, `${k.n} bank rows are not matched`, `${base}?tab=bank`);
  }
  if (dom >= 15 && !(await db.select({ id: T.id }).from(T).where(eq(T.period, prev)).limit(1)).length) await alertOnce(`2b:${prev}`, `GSTR-2B of ${prev} is ready on the GST portal: download it and upload it here`, `${base}?tab=gstr2b&period=${prev}`);
  const live = await liveState(); if (!live.ready) await alertOnce(`ca:${periodOf(now)}`, `CA approval is pending on ${live.missing.length} point(s): automatic GST invoices are waiting`, `${base}?tab=approvals`);
  // customers billed by the platform whose GST profile cannot give a correct invoice
  const { gstinProblem } = await import("@/lib/gst"), since = new Date(+now - 35 * 86400_000);
  const orgs = await db.select().from(schema.orgs).where(sql`${schema.orgs.id} in (select ${schema.shipments.orgId} from ${schema.shipments} where ${schema.shipments.createdAt} > ${since.toISOString()})`);
  const poor = orgs.map((o) => ({ o, why: gstinProblem(o.gstin) ? "bad" : !(o.address as { state?: string } | null)?.state ? "incomplete" : "" })).filter((x) => x.why);
  for (const { o, why } of poor) await db.insert(schema.inAppAlerts).values({ id: `al_gst_${why}_${periodOf(now)}_${o.id}`, orgId: o.id, kind: "billing", title: why === "bad" ? "Your GSTIN looks wrong: please correct it so your invoices are valid" : "Add your billing address and State for correct GST invoices", href: "/portal/billing/gst/?tab=profile" }).onConflictDoNothing();
}
