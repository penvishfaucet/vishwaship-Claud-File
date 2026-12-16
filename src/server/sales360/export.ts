import "server-only";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { SOURCE_LABEL } from "@/lib/crm";
import { isStage, leadRef, lostReasonLabel, qualityLabel, s360Outcome, stageLabel } from "@/lib/sales360";
import { callListLabel, callListOf } from "@/lib/sales360-calls";
import { businessLabel, channelLabel, shipLabel } from "@/lib/sales360-class";
import { type Actor, type LeadFilter, leadWhere, namesOf, s360Settings, withList } from "./core";

export const EXPORT_MAX = 5000;
const ist = (d: Date | null | undefined) => (d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : "");
/** Spreadsheet formula-injection guard. */
const safe = (v: unknown) => { const s = v == null ? "" : String(v); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };

/** Rows for the XLSX export: the same where-clause as the list (tab + filters + visibility). */
export async function exportRows(a: Actor, f: LeadFilter, format: "xlsx" | "csv" = "xlsx") {
  const db = await getDb();
  const L = schema.crmLeads;
  f = await withList({ ...f, listSql: undefined });
  const st = a.s360 === "executive" ? await s360Settings() : null;
  const rows = await db.select().from(L).where(leadWhere(a, { ...f, view: f.view || "all" }, new Date(), { teamVisible: !!st?.teamVisible }))
    .orderBy(desc(L.createdAt)).limit(EXPORT_MAX);
  const names = await namesOf(rows.map((r) => r.assignedTo));
  const orgIds = rows.map((r) => r.orgId).filter(Boolean) as string[];
  // recharge totals for converted / recharge-pending leads (amounts only — no wallet, KYC or bank details)
  const R = schema.recharges;
  const rech = orgIds.length ? await db.select({ org: R.orgId, n: sql<number>`count(*)::int`, paise: sql<number>`sum(${R.amountPaise})::bigint`, last: sql<Date | null>`max(coalesce(${R.paidAt}, ${R.createdAt}))` })
    .from(R).where(sql`${inArray(R.orgId, orgIds)} and ${eq(R.status, "credited")} and ${R.method} <> 'demo'`).groupBy(R.orgId) : [];
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(isStage(f.stage) ? stageLabel(f.stage!) : "Leads");
  ws.columns = [
    { header: "Lead", key: "ref", width: 10 }, { header: "Name", key: "name", width: 22 }, { header: "Business name", key: "company", width: 22 },
    { header: "Mobile", key: "mobile", width: 14 }, { header: "Email", key: "email", width: 22 }, { header: "City", key: "city", width: 14 }, { header: "Step", key: "stage", width: 16 },
    { header: "Close reason", key: "reason", width: 16 }, { header: "Business type", key: "biz", width: 20 }, { header: "Sells on", key: "ch", width: 20 },
    { header: "Shipping", key: "ship", width: 16 }, { header: "Priority", key: "q", width: 9 }, { header: "Monthly orders", key: "vol", width: 14 },
    { header: "Executive", key: "owner", width: 18 }, { header: "Source", key: "src", width: 14 }, { header: "Campaign", key: "camp", width: 24 },
    { header: "Call list", key: "list", width: 16 }, { header: "Calls made", key: "calls", width: 10 }, { header: "Last call", key: "call", width: 16 }, { header: "Last call (IST)", key: "callAt", width: 17 }, { header: "Last note", key: "note", width: 40 }, { header: "Next follow-up (IST)", key: "next", width: 17 },
    { header: "Account linked", key: "acct", width: 12 }, { header: "Converted on", key: "conv", width: 17 }, { header: "First recharge (₹)", key: "first", width: 14 },
    { header: "Recharges", key: "rn", width: 10 }, { header: "Total recharged (₹)", key: "rt", width: 15 }, { header: "Last recharge", key: "rl", width: 17 },
    { header: "Created (IST)", key: "created", width: 17 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  for (const l of rows) {
    const r = l.orgId ? rech.find((x) => x.org === l.orgId) : undefined;
    ws.addRow({
      ref: leadRef(l.leadNo), name: safe(l.name), company: safe(l.company), mobile: safe(l.mobile), email: safe(l.email), city: safe(l.city), stage: stageLabel(l.stage),
      reason: l.stage === "closed" ? lostReasonLabel(l.lostReason) : "", biz: businessLabel(l.businessType), ch: channelLabel(l.sellChannel),
      ship: shipLabel(l.segment), q: qualityLabel(l.quality), vol: safe(l.monthlyShipments ?? l.volume ?? ""), owner: l.assignedTo ? names.get(l.assignedTo) ?? "" : "Unassigned",
      src: SOURCE_LABEL[l.source] ?? l.source, camp: safe(l.campaign), list: callListLabel(callListOf(l)), calls: l.callAttempts, callAt: ist(l.lastCallAt), call: s360Outcome(l.lastCallOutcome)?.label ?? safe(l.lastCallOutcome ?? ""), note: safe(l.lastNote), next: ist(l.nextFollowUpAt),
      acct: l.orgId ? "Yes" : "No", conv: ist(l.convertedAt), first: l.firstRechargePaise ? l.firstRechargePaise / 100 : "",
      rn: r ? Number(r.n) : "", rt: r ? Number(r.paise) / 100 : "", rl: ist(r?.last ? new Date(r.last) : null), created: ist(l.createdAt),
    });
  }
  const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const name = `sales360-${isStage(f.stage) ? f.stage : "leads"}-${day}.${format}`;
  if (format === "csv") return { buf: new TextEncoder().encode((await wb.csv.writeBuffer()).toString()).buffer as ArrayBuffer, count: rows.length, name };
  return { buf: (await wb.xlsx.writeBuffer()) as ArrayBuffer, count: rows.length, name };
}
