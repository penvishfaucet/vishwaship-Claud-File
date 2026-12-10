import { audit } from "@/server/audit";
import { apiError } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { isMgr, listLeads, namesOf } from "@/server/sales360/core";
import { toCsv } from "@/lib/csv";
import { istShort } from "@/lib/crm";
import { lostReasonLabel, qualityLabel, requirementText, stageLabel } from "@/lib/sales360";

/** Sales360 leads as CSV (the same filters as the list). Owner / sales manager only; cells are formula-injection safe. */
export async function GET(req: Request) {
  const a = await apiActor();
  if (!a || !isMgr(a)) return apiError(403, "forbidden", "Only the owner or a sales manager can export leads");
  const sp = new URL(req.url).searchParams;
  const f = { view: sp.get("view") ?? "all", q: sp.get("q") ?? "", source: sp.get("source") ?? "", stage: sp.get("stage") ?? "", quality: sp.get("quality") ?? "", owner: sp.get("owner") ?? "", from: sp.get("from") ?? "", to: sp.get("to") ?? "" };
  const { rows } = await listLeads(a, f, 5000);
  const names = await namesOf(rows.map((r) => r.assignedTo));
  const csv = toCsv(
    ["Lead", "Name", "Business", "Mobile", "Email", "City", "Source", "Campaign", "Ad", "Stage", "Quality", "Score", "Monthly orders", "Requirement", "Owner", "Next follow-up (IST)", "Lost reason", "Created (IST)"],
    rows.map((l) => [`VS-${l.leadNo}`, l.name, l.company, l.mobile, l.email, l.city, l.source, l.campaign, l.adName, stageLabel(l.stage), qualityLabel(l.quality), l.score, l.monthlyShipments, requirementText(l), l.assignedTo ? names.get(l.assignedTo) ?? "" : "Unassigned", l.nextFollowUpAt ? istShort(l.nextFollowUpAt) : "", lostReasonLabel(l.lostReason), istShort(l.createdAt)]),
  );
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.export", targetType: "crm_lead", details: { ...f, rows: rows.length } });
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="sales360-leads-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" } });
}
