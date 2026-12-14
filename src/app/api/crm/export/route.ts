import { apiError } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { S360Error } from "@/server/sales360/core";
import { audit } from "@/server/audit";
import { rateLimit } from "@/server/security/rate-limit";

/**
 * Report export for the CRM app: CSV, Excel, or a print-ready page (the phone's "Save as PDF").
 * Same data and the same role checks as the screen; every export is written to the audit log.
 */
export const dynamic = "force-dynamic";

type Sheet = { title: string; period: string; columns: string[]; rows: Array<Array<string | number>>; note?: string };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
// spreadsheet formula injection guard: a cell starting with = + - @ is shown as text
const safeCell = (v: string | number) => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export async function GET(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Please sign in");
  if (!(await rateLimit(`crm-export:${a.userId}`, 60, 3600)).ok) return apiError(429, "rate_limited", "Too many exports — try again later");
  const q = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string>;
  const format = q.format === "xlsx" ? "xlsx" : q.format === "pdf" ? "pdf" : "csv";
  let t: Sheet;
  try {
    const rep = await import("@/server/crm-app/reports");
    if (q.key === "daily") {
      const d = await rep.dailyReport(a, q.day ?? "", q.user);
      const { rupees } = await import("@/server/crm-app/base");
      const hm = (x: Date | null) => (x ? new Date(x).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : "");
      t = {
        title: "Daily sales report", period: d.day,
        columns: ["Employee", "Sign-in", "Last seen", "Active min", "Break min", "Assigned", "Contacted", "Untouched", "Calls", "Connected", "WhatsApp", "Replies", "Follow-ups done", "Follow-ups missed", "Meetings", "Demos", "Accounts", "KYC", "First shipments", "Recharges", "Recharge amount", "Conversions", "Commission", "Tomorrow follow-ups", "Note"],
        rows: d.rows.map((r) => [r.name, hm(r.stats.firstLogin), hm(r.stats.lastSeen), r.stats.activeMinutes, r.breakMinutes, r.stats.assigned, r.stats.contactedNew, r.stats.untouched, r.stats.calls, r.stats.connected, r.stats.wa, r.stats.replies,
          r.stats.fuDone, r.stats.fuMissed, r.stats.meetingsDone, r.stats.demosDone, r.stats.accounts, r.stats.kyc, r.stats.firstShipments, r.stats.rechargeCount, rupees(r.stats.rechargePaise), r.stats.conversions, rupees(r.stats.commissionPaise), r.tomorrow, r.note ?? ""]),
      };
    } else {
      t = await rep.report(a, (q.key ?? "activity").replace(/-/g, "_"), { period: q.period, from: q.from, to: q.to, userId: q.user, connected: q.connected });
    }
  } catch (e) {
    if (e instanceof S360Error) return apiError(e.code === "forbidden" ? 403 : 422, e.code === "forbidden" ? "forbidden" : "validation_error", e.message);
    console.error("[crm export]", e);
    return apiError(500, "internal_error", "Could not build the report");
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "crm_app.export", details: { key: q.key, format, period: t.period, rows: t.rows.length, user: q.user || null } });
  const name = `vishwaship-${(q.key || "report").replace(/[^a-z0-9_-]/gi, "")}-${t.period.replace(/[^0-9A-Za-z-]+/g, "_")}`.slice(0, 80);
  if (format === "csv") {
    const line = (r: Array<string | number>) => r.map((c) => { const v = String(safeCell(c)); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(",");
    const body = "﻿" + [line(t.columns), ...t.rows.map(line)].join("\r\n");
    return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"`, "cache-control": "no-store" } });
  }
  if (format === "xlsx") {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = "Vishwaship CRM";
    const ws = wb.addWorksheet(t.title.slice(0, 31));
    ws.addRow([`${t.title} — ${t.period}`]).font = { bold: true, size: 13 };
    if (t.note) ws.addRow([t.note]).font = { italic: true, color: { argb: "FF5E6B85" } };
    ws.addRow([]);
    const h = ws.addRow(t.columns);
    h.font = { bold: true, color: { argb: "FFFFFFFF" } };
    h.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF051C46" } }; });
    for (const r of t.rows) ws.addRow(r.map(safeCell));
    ws.columns.forEach((c, i) => { c.width = Math.min(48, Math.max(10, t.columns[i]?.length ?? 10, ...t.rows.slice(0, 200).map((r) => String(r[i] ?? "").length))); });
    ws.views = [{ state: "frozen", ySplit: t.note ? 4 : 3 }];
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    return new Response(buf, { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${name}.xlsx"`, "cache-control": "no-store" } });
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(name)}</title>
<style>body{font-family:Archivo,system-ui,sans-serif;color:#0f1b33;margin:24px}h1{font-size:18px;color:#051C46;margin:0}.p{color:#5e6b85;font-size:12px;margin:4px 0 12px}
table{border-collapse:collapse;width:100%;font-size:10.5px}th{background:#051C46;color:#fff;text-align:left;padding:5px}td{border-bottom:1px solid #e3e8f0;padding:4px 5px;vertical-align:top}
.b{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #FE6519;padding-bottom:8px;margin-bottom:8px}@page{size:A4 landscape;margin:12mm}@media print{.np{display:none}}</style></head>
<body><div class="b"><div><h1>${esc(t.title)}</h1><div class="p">${esc(t.period)} · generated ${esc(new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))} by ${esc(a.name)}</div></div><b style="color:#051C46">Vishwaship CRM</b></div>
${t.note ? `<p class="p">${esc(t.note)}</p>` : ""}<button class="np" onclick="print()" style="margin-bottom:10px;padding:8px 14px">Save as PDF / Print</button>
<table><thead><tr>${t.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>
<script>setTimeout(function(){try{print()}catch(e){}},400)</script></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" } });
}
