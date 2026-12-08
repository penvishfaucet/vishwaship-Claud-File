import { Flash, Head } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { hiringDashboard } from "@/server/team/hiring/dashboard";
import { requireTeam } from "@/server/team/session";

export default async function Reports({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("report", "view");
  const d = await hiringDashboard(ctx);
  const ex = can(ctx, "report", "export");
  const files = [["candidates", "Candidates", "One row per application with stage and dates."], ["openings", "Openings", "Hiring requests, positions and how many are filled."], ["interviews", "Upcoming interviews", "Schedule, panel and scorecard progress."]];
  return (
    <>
      <Head title="Reports" sub="Hiring numbers for the departments you can see. Exports never include pay, KYC or bank details." />
      <Flash sp={sp} />
      <div className="tm-grid" style={{ marginBottom: 14 }}>
        <div className="tm-tile"><b>{d.tiles.openPositions}</b><span>Open positions</span></div><div className="tm-tile"><b>{d.tiles.activeCandidates}</b><span>Active candidates</span></div>
        <div className="tm-tile"><b>{d.tiles.newThisWeek}</b><span>New in 7 days</span></div><div className="tm-tile"><b>{d.tiles.timeToHireDays ?? "—"}</b><span>Days to hire (average)</span></div>
      </div>
      <section className="tm-card"><h2>Download as a spreadsheet (CSV)</h2>
        {ex ? <ul className="tm-time">{files.map(([k, n, h]) => <li key={k}><a href={`/api/team/export/?kind=${k}`}><b>{n}</b></a><div className="tm-small tm-muted">{h} Each download is recorded in the audit log.</div></li>)}</ul> : <p className="tm-muted">Your role can view reports but cannot download them.</p>}
      </section>
    </>
  );
}
