import "server-only";
import { sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { formatINR } from "@/lib/money";
import { ExpenseError } from "../expenses";
import type { Line, Recon, Snapshot } from "./engine";

/**
 * Reconciliation: worked out fresh from the records every time, nothing is guessed or filled in. Staff can mark a finding
 * "disputed" or "resolved" with a note; when the amount changes afterwards it opens again.
 */
export const CHECKS = {
  cost_missing: ["Missing courier cost", "Booked, but no courier cost is recorded"],
  wallet: ["Customer deduction differs", "The wallet took more or less than the charges on the shipment"],
  refund_customer: ["Refund to customer missing", "Cancelled, but the freight is not fully back in the wallet"],
  refund_courier: ["Courier refund pending", "Cancelled, but the courier still keeps its charge"],
  duplicate: ["Duplicate transaction", "The same thing is recorded or charged twice"],
  partner_line: ["Unexpected courier deduction", "A courier passbook line that our records do not explain"],
  weight: ["Weight charge not recovered", "The courier charged extra weight and the customer has not paid it"],
  gst: ["GST does not add up", "The GST on a courier bill line is not 18% of its amount"],
  cod_courier: ["COD not received from courier", "Delivered some days ago, the courier has not paid"],
  cod_short: ["COD received differs", "The courier paid less or more than the COD amount, or for an unknown AWB"],
  cod_customer: ["COD not in a payout", "Received from the courier, not yet in a customer payout"],
  loss: ["Loss-making shipment", "It cost more than the customer paid"],
} as const;
export type CheckKey = keyof typeof CHECKS;
export type Finding = { key: string; check: CheckKey; awb: string; shipmentId: string | null; who: string; detail: string; paise: number; href: string; status: Recon; note: string | null };
type Row = Record<string, unknown>;
const rowsOf = (r: unknown) => ((r as { rows?: Row[] }).rows ?? (r as Row[])), n = (v: unknown) => Number(v ?? 0) || 0;
export const COD_DAYS_KEY = "finance_alerts";

export async function findings(s: Pick<Snapshot, "lines" | "period">, now = new Date()): Promise<Finding[]> {
  const db = await getDb(), out: Finding[] = [], own = (await (await import("../own-accounts")).ownAccountIds()), ids = new Map(s.lines.map((l) => [l.id, l]));
  const from = new Date(`${s.period.from}T00:00:00+05:30`), to = new Date(`${s.period.to}T23:59:59.999+05:30`);
  const add = (check: CheckKey, id: string, f: Partial<Finding> & { paise: number }, status: Recon = "Mismatch Detected") => out.push({ key: `${check}:${id}`, check, awb: "", shipmentId: null, who: "", detail: CHECKS[check][1], href: "", note: null, status, ...f });
  const ship = (l: Line) => ({ awb: l.awb ?? l.orderNumber, shipmentId: l.id, who: l.customer, href: `/admin/shipments/${l.id}/` });
  for (const l of s.lines) {
    if (l.remarks.includes("Courier cost missing")) add("cost_missing", l.id, { ...ship(l), paise: l.revenue, detail: `${l.courier}: the customer paid ${formatINR(l.revenue)} before GST, no cost is recorded` }, "Missing Data");
    if (l.remarks.some((r) => r.startsWith("Wallet took") || r === "No wallet entry")) add("wallet", l.id, { ...ship(l), paise: l.walletOff, detail: l.remarks.find((r) => r.startsWith("Wallet took") || r === "No wallet entry")! }, l.walletDebit ? "Mismatch Detected" : "Missing Data");
    if (l.refundDue) add("refund_customer", l.id, { ...ship(l), paise: l.refundDue });
    if (l.group === "cancelled" && l.cost + l.coFwd.gst > 100) add("refund_courier", l.id, { ...ship(l), who: l.partner, paise: l.cost + l.coFwd.gst });
    if (l.pendingRecovery > 0) add("weight", l.id, { ...ship(l), paise: l.pendingRecovery }, "Pending");
    if (l.group !== "cancelled" && l.profit < 0) add("loss", l.id, { ...ship(l), paise: l.profit, detail: `${l.courier}, ${l.statusText}: charged ${formatINR(l.revenue)}, cost ${formatINR(l.cost)}` });
  }
  const twice = new Map<string, Line[]>();
  for (const l of s.lines) if (l.awb && l.group !== "cancelled") twice.set(l.awb.toUpperCase(), [...(twice.get(l.awb.toUpperCase()) ?? []), l]);
  for (const [awb, ls] of twice) if (ls.length > 1) add("duplicate", `awb:${awb}`, { ...ship(ls[0]), paise: ls.slice(1).reduce((t, l) => t + l.revenue, 0), detail: `AWB ${awb} is on ${ls.length} bookings` });
  const days = n((await getSetting<{ codDays?: number }>(COD_DAYS_KEY, {})).value.codDays) || 10, late = new Date(+now - days * 86400_000);
  const [lines, dupExp, gst, cod, odd, wait] = await Promise.all([
    db.execute(sql`select l.id, l.awb, l.amount_paise, l.diff_paise, l.verdict, l.note, l.description, l.wallet_id, w.label from partner_statement_lines l join partner_wallets w on w.id = l.wallet_id where l.verdict in ('over', 'duplicate', 'unknown', 'not_ours') and l.resolution is null and l.at >= ${from} and l.at <= ${to} order by l.at desc limit 500`),
    db.execute(sql`select category, coalesce(vendor, '') as vendor, invoice_number, count(*) as c, max(amount_paise) as amt, min(id) as id from business_expenses where coalesce(invoice_number, '') <> '' and schedule_id is null and spent_on >= ${from} and spent_on <= ${to} group by 1, 2, 3 having count(*) > 1`),
    db.execute(sql`select l.id, l.awb, l.shipment_id, l.taxable_paise, l.gst_paise, b.number, b.supplier_name from courier_bill_lines l join courier_bills b on b.id = l.bill_id where b.doc_date >= ${from} and b.doc_date <= ${to} and l.gst_paise <> 0 and abs(l.gst_paise - round(l.taxable_paise * 0.18)) > 100 limit 300`),
    db.execute(sql`select s.id, s.awb, s.org_id, s.carrier_name, s.delivered_at, o.cod_amount_paise as cod, g.business_name from shipments s join orders o on o.id = s.order_id join orgs g on g.id = s.org_id where s.status = 'delivered' and o.cod_amount_paise > 0 and s.delivered_at >= ${from} and s.delivered_at <= ${to} and s.delivered_at < ${late} and not exists (select 1 from cod_receipts r where r.shipment_id = s.id) limit 1000`),
    db.execute(sql`select r.id, r.awb, r.shipment_id, r.amount_paise, r.expected_paise, r.status, g.business_name from cod_receipts r left join orgs g on g.id = r.org_id where r.status in ('short', 'excess', 'unknown_awb', 'not_cod') and coalesce(r.remitted_on, r.created_at) >= ${from} and coalesce(r.remitted_on, r.created_at) <= ${to} limit 500`),
    db.execute(sql`select r.id, r.awb, r.shipment_id, r.amount_paise, r.org_id, g.business_name from cod_receipts r left join orgs g on g.id = r.org_id where r.status in ('matched', 'accepted') and coalesce(r.remitted_on, r.created_at) >= ${from} and coalesce(r.remitted_on, r.created_at) <= ${to} and not exists (select 1 from cod_remittance_items i join cod_remittances m on m.id = i.remittance_id where i.shipment_id = r.shipment_id and m.status <> 'cancelled') limit 1000`),
  ]);
  for (const x of rowsOf(lines)) add(x.verdict === "duplicate" ? "duplicate" : "partner_line", String(x.id), { awb: String(x.awb ?? ""), who: String(x.label), paise: x.verdict === "over" ? -n(x.diff_paise) : -n(x.amount_paise), detail: String(x.note ?? x.description ?? ""), href: `/admin/partner-wallets/${x.wallet_id}/?show=problems` });
  for (const x of rowsOf(dupExp)) add("duplicate", `exp:${x.id}`, { who: String(x.vendor || x.category), paise: n(x.amt) * (n(x.c) - 1), detail: `Expense invoice ${x.invoice_number} is entered ${x.c} times`, href: "?tab=expenses" });
  for (const x of rowsOf(gst)) add("gst", String(x.id), { awb: String(x.awb ?? ""), who: String(x.supplier_name), paise: n(x.gst_paise) - Math.round(n(x.taxable_paise) * 0.18), detail: `Bill ${x.number}: GST ${formatINR(n(x.gst_paise))} on ${formatINR(n(x.taxable_paise))}`, href: "/admin/finance-gst/?tab=purchases" });
  for (const x of rowsOf(cod)) if (!own.includes(String(x.org_id))) add("cod_courier", String(x.id), { awb: String(x.awb ?? ""), shipmentId: String(x.id), who: String(x.carrier_name), paise: n(x.cod), detail: `${x.business_name}: delivered ${Math.floor((+now - +new Date(x.delivered_at as string)) / 86400_000)} days ago`, href: "/admin/cod-remittance/" }, "Pending");
  for (const x of rowsOf(odd)) add("cod_short", String(x.id), { awb: String(x.awb), shipmentId: (x.shipment_id as string | null) ?? null, who: String(x.business_name ?? "Not known"), paise: n(x.amount_paise) - n(x.expected_paise), detail: `Received ${formatINR(n(x.amount_paise))}, expected ${x.expected_paise == null ? "not known" : formatINR(n(x.expected_paise))}`, href: "/admin/cod-remittance/" });
  for (const x of rowsOf(wait)) if (!own.includes(String(x.org_id))) add("cod_customer", String(x.id), { awb: String(x.awb), shipmentId: (x.shipment_id as string | null) ?? null, who: String(x.business_name ?? ""), paise: n(x.amount_paise), href: "/admin/cod-remittance/" }, "Pending");
  const said = new Map((await db.select().from(schema.finFindings)).map((f) => [f.key, f]));
  for (const f of out) {
    const d = said.get(f.key);
    if (d && Math.abs(d.amountPaise - f.paise) <= 100) { f.status = d.status === "disputed" ? "Disputed" : "Resolved"; f.note = d.note; }
    else if (f.shipmentId && ids.get(f.shipmentId)?.recon === "Disputed") f.status = "Disputed";
  }
  return out.sort((a, b) => Math.abs(b.paise) - Math.abs(a.paise));
}
export const isOpen = (f: Finding) => f.status !== "Resolved";

export async function decideFinding(actor: string, a: { key: string; status: "disputed" | "resolved" | "reopen"; note: string; paise: number }) {
  const db = await getDb(), F = schema.finFindings, [check, ...rest] = a.key.split(":");
  if (!(check in CHECKS) || !rest.length) throw new ExpenseError("Finding not found");
  if (a.status === "reopen") await db.execute(sql`delete from fin_findings where key = ${a.key}`);
  else {
    if (a.note.trim().length < 3) throw new ExpenseError("Write a short note");
    const v = { status: a.status, note: a.note.trim().slice(0, 300), amountPaise: a.paise, decidedBy: actor, decidedAt: new Date() };
    await db.insert(F).values({ key: a.key, ...v }).onConflictDoUpdate({ target: F.key, set: v });
  }
  await audit({ actorUserId: actor, actorKind: "staff", action: `finance.finding_${a.status}`, targetType: "finding", targetId: a.key, details: { note: a.note, paise: a.paise } });
}
