import Link from "next/link";
import { Empty, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { STATUS_LABEL } from "@/lib/team/transitions";
import { roleLabel, ROLE_KEYS } from "@/lib/team/permissions";
import { previewAction } from "@/server/team/actions";
import { approvalQueue } from "@/server/team/approvals";
import { can } from "@/server/team/authz";
import { hiringDashboard } from "@/server/team/hiring/dashboard";
import { MODE_LABEL, upcomingInterviews } from "@/server/team/hiring/interviews";
import { listDepartments } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

/** Home of the team portal. People with hiring access see the Hiring Dashboard; everyone else sees what is waiting for them. */
export default async function TeamHome({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam();
  const interviews = (await upcomingInterviews(ctx)).slice(0, 6);
  const approvals = (await approvalQueue(ctx)).filter((a) => a.canDecide).slice(0, 5);
  const waiting = (
    <div className="tm-two">
      <section className="tm-card" aria-labelledby="h-int"><h2 id="h-int">Upcoming interviews</h2>
        {interviews.length ? <ul className="tm-time">{interviews.map((r) => <li key={r.i.id}><Link href={`/team/candidates/${r.app.id}/?tab=interviews`}><b>{r.cand.name}</b> — {r.vac.title}</Link><div className="tm-small tm-muted">{dDateTime(r.i.startsAt)} · {MODE_LABEL[r.i.mode] ?? r.i.mode} · Scorecards {r.scorecardsDone}/{r.scorecardsTotal}</div></li>)}</ul> : <p className="tm-muted">No interviews are scheduled.</p>}
      </section>
      <section className="tm-card" aria-labelledby="h-apr"><h2 id="h-apr">Waiting for your approval</h2>
        {approvals.length ? <ul className="tm-time">{approvals.map((a) => <li key={a.id}><Link href="/team/approvals/">{a.title}</Link><div className="tm-small tm-muted">Due {dDateTime(a.dueAt)}</div></li>)}</ul> : <p className="tm-muted">Nothing is waiting for you.</p>}
      </section>
    </div>
  );
  if (!can(ctx, "hiring", "view")) {
    return <><Head title={`Welcome, ${ctx.name.split(" ")[0]}`} sub="Here is what needs you today." /><Flash sp={sp} />{waiting}
      {!interviews.length && !approvals.length ? <Empty>You are all caught up. Your daily work screens arrive in the next phase of this portal.</Empty> : null}</>;
  }
  const d = await hiringDashboard(ctx);
  const t = d.tiles;
  const max = Math.max(1, ...d.funnel.map((f) => f.n));
  const deps = ctx.isSuperAdmin ? await listDepartments() : [];
  return (
    <>
      <Head title="Hiring overview" sub="Counts cover the departments you can see. Tap a tile to open the list.">
        {can(ctx, "requisition", "create") ? <Link className="tm-btn auto" href="/team/openings/new/">New hiring request</Link> : null}
      </Head>
      <Flash sp={sp} />
      <div className="tm-grid" style={{ marginBottom: 14 }}>
        <Link className="tm-tile" href="/team/openings/?status=approved"><b>{t.openPositions}</b><span>Open positions</span><small>Openings not yet filled, in open or paused vacancies</small></Link>
        <Link className="tm-tile" href="/team/candidates/"><b>{t.activeCandidates}</b><span>Active candidates</span><small>Not joined, declined or withdrawn · {t.newThisWeek} new in 7 days</small></Link>
        <Link className="tm-tile" href="/team/interviews/"><b>{t.interviewsThisWeek}</b><span>Interviews in next 7 days</span><small>Scheduled or moved, not cancelled</small></Link>
        {d.canSeeOffers ? <Link className="tm-tile" href="/team/offers/"><b>{t.offersWaiting}</b><span>Offers waiting for candidate</span><small>{t.offersToApprove} waiting for founder approval</small></Link> : null}
        {can(ctx, "kyc", "view") ? <Link className="tm-tile" href="/team/onboarding/"><b>{t.documentsToCheck}</b><span>Documents to check</span><small>{t.joiningSoon} signed and joining soon</small></Link> : null}
        <div className="tm-tile"><b>{t.timeToHireDays ?? "—"}</b><span>Days to hire (average)</span><small>Application to joining, last 90 days</small></div>
      </div>
      <div className="tm-two">
        <section className="tm-card" aria-labelledby="h-fun"><h2 id="h-fun">Candidates by stage</h2>
          {d.funnel.length ? <table className="tm-table"><thead><tr><th>Stage</th><th>Candidates</th><th aria-hidden="true"></th></tr></thead><tbody>
            {d.funnel.map((f) => <tr key={f.status}><td data-l="Stage"><Link href={`/team/candidates/?status=${f.status}`}>{STATUS_LABEL[f.status] ?? f.status}</Link></td><td data-l="Candidates">{f.n}</td><td style={{ width: "45%" }}><div className="tm-bar" style={{ width: `${(f.n / max) * 100}%` }} /></td></tr>)}
          </tbody></table> : <p className="tm-muted">No applications yet. Publish an opening and share its link.</p>}
        </section>
        <section className="tm-card" aria-labelledby="h-dep"><h2 id="h-dep">By department</h2>
          <table className="tm-table"><thead><tr><th>Department</th><th>Open</th><th>Active</th></tr></thead><tbody>
            {d.byDepartment.map((x) => <tr key={x.id}><td data-l="Department"><Link href={`/team/candidates/?departmentId=${x.id}`}>{x.name}</Link></td><td data-l="Open positions">{x.open}</td><td data-l="Active candidates">{x.active}</td></tr>)}
          </tbody></table>
        </section>
      </div>
      {waiting}
      {ctx.isSuperAdmin ? (
        <details className="tm-more"><summary>Preview the portal as another role</summary>
          <p className="tm-small tm-muted">See exactly what a role can see. The preview is read-only and ends when you leave it.</p>
          <form action={previewAction} className="tm-row">
            <select name="role" aria-label="Role" style={{ maxWidth: 240 }}>{ROLE_KEYS.filter((r) => r !== "super_admin").map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</select>
            <select name="departmentId" aria-label="Department" style={{ maxWidth: 220 }}>{deps.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            <button className="tm-btn alt auto" type="submit">Start preview</button>
          </form>
        </details>
      ) : null}
      <p className="tm-small tm-muted"><Status value="ok" label="How we count" /> Each application is counted once, at its current stage. Full counting rules are in the Phase 1 report.</p>
    </>
  );
}
