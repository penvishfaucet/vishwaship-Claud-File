import { NextResponse } from "next/server";
import { STATUS_LABEL } from "@/lib/team/transitions";
import { teamAudit } from "@/server/team/audit";
import { listApplications } from "@/server/team/hiring/applications";
import { upcomingInterviews } from "@/server/team/hiring/interviews";
import { listOpenings } from "@/server/team/hiring/requisitions";
import { apiTeam } from "@/server/team/session";

export const dynamic = "force-dynamic";
const cell = (v: unknown) => { const s = v == null ? "" : String(v); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
const day = (d: Date | null | undefined) => (d ? new Date(+d + 5.5 * 3600_000).toISOString().slice(0, 10) : "");

/**
 * CSV exports. Needs the "export" permission; rows are limited to what the person may see (the same list functions
 * as the screens). Salary, KYC and bank details are never exported from here. Every export is recorded in the audit log.
 */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const kind = sp.get("kind") ?? "";
  const ctx = await apiTeam(kind === "candidates" ? "application" : "report", "export");
  if (!ctx) return NextResponse.json({ error: "You do not have permission to export this." }, { status: 403 });
  let head: string[] = [], rows: unknown[][] = [];
  if (kind === "candidates") {
    const list = await listApplications(ctx, { q: sp.get("q") ?? undefined, status: sp.get("status") ?? undefined, departmentId: sp.get("departmentId") ?? undefined, vacancyId: sp.get("vacancyId") ?? undefined, assignedToMe: sp.get("mine") === "1" });
    head = ["Reference", "Name", "Email", "Mobile", "Opening", "Department", "Stage", "Source", "Applied on"];
    rows = list.map((r) => [r.app.referenceId, r.cand.name, r.cand.email, r.cand.mobile, r.vac.title, r.dep.name, STATUS_LABEL[r.app.status] ?? r.app.status, r.app.source === "added_by_hr" ? "Added by HR" : "Application link", day(r.app.createdAt)]);
  } else if (kind === "openings") {
    const list = await listOpenings(ctx);
    head = ["Number", "Role", "Department", "Positions", "Filled", "Request status", "Vacancy status", "Target date", "Raised on"];
    rows = list.map(({ r, v, d }) => [r.number, r.title, d.name, v?.openings ?? r.headcount, v?.filled ?? 0, STATUS_LABEL[r.status] ?? r.status, v ? STATUS_LABEL[v.status] ?? v.status : "Not published", day(r.targetDate), day(r.createdAt)]);
  } else if (kind === "interviews") {
    const list = await upcomingInterviews(ctx);
    head = ["Candidate", "Opening", "Round", "Starts (India time)", "Mode", "Panel", "Scorecards done"];
    rows = list.map((r) => [r.cand.name, r.vac.title, r.i.round, new Date(+r.i.startsAt + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " "), r.i.mode, r.panel.map((p) => p.name).join("; "), `${r.scorecardsDone}/${r.scorecardsTotal}`]);
  } else return NextResponse.json({ error: "Unknown export." }, { status: 400 });
  await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "report.export", targetType: "export", targetId: kind, details: { rows: rows.length } });
  const csv = "\uFEFF" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  return new NextResponse(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="vishwaship-${kind}-${day(new Date())}.csv"`, "cache-control": "private, no-store" } });
}
