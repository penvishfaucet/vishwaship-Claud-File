import { Flash, Head } from "@/components/team/ui";
import { hiringDashboard } from "@/server/team/hiring/dashboard";
import { EXPORTS, exportsLeft, mayExport } from "@/server/team/owner/exports";
import { requireTeam } from "@/server/team/session";

export default async function Reports({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("report", "view");
  const d = await hiringDashboard(ctx);
  const left = await exportsLeft(ctx);
  const files = [["candidates", "Candidates", "One row per application with stage and dates."], ["openings", "Openings", "Hiring requests, positions and how many are filled."], ["interviews", "Upcoming interviews", "Schedule, panel and scorecard progress."],
    ["payroll-inputs", "Attendance for payroll", "This month's attendance and approved leave. No salary figures."], ["leads", "Sales leads", "Open leads you can see."], ["campaigns", "Campaigns", "Budget, spend and leads for each campaign."],
    ["expenses", "Expense claims", "Claims you can see, with status."], ["payables", "Bills to pay", "Bills with status and payment reference."]].filter(([k]) => EXPORTS[k] && mayExport(ctx, k));
  return (
    <>
      <Head title="Reports" sub="Hiring numbers for the departments you can see. Exports never include pay, KYC or bank details." />
      <Flash sp={sp} />
      <div className="tm-grid" style={{ marginBottom: 14 }}>
        <div className="tm-tile"><b>{d.tiles.openPositions}</b><span>Open positions</span></div><div className="tm-tile"><b>{d.tiles.activeCandidates}</b><span>Active candidates</span></div>
        <div className="tm-tile"><b>{d.tiles.newThisWeek}</b><span>New in 7 days</span></div><div className="tm-tile"><b>{d.tiles.timeToHireDays ?? "—"}</b><span>Days to hire (average)</span></div>
      </div>
      <section className="tm-card"><h2>Download as a spreadsheet (CSV)</h2>
        {files.length ? <><ul className="tm-time">{files.map(([k, n, h]) => <li key={k}><a href={`/api/team/export/?kind=${k}`}><b>{n}</b></a><div className="tm-small tm-muted">{h}</div></li>)}</ul>
          <p className="tm-small tm-muted">A file holds only what you can see on screen. Each download is recorded. You have {left.left} of {left.perDay} downloads left today.</p></> : <p className="tm-muted">Your role can view reports but cannot download them.</p>}
      </section>
    </>
  );
}
