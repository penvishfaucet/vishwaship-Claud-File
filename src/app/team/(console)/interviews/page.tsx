import Link from "next/link";
import { Empty, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { can } from "@/server/team/authz";
import { MODE_LABEL, upcomingInterviews } from "@/server/team/hiring/interviews";
import { requireTeam } from "@/server/team/session";

export default async function Interviews({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; mine?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("interview", "view");
  const all = await upcomingInterviews(ctx);
  const rows = sp.mine === "1" ? all.filter((r) => r.panel.some((p) => p.userId === ctx.userId)) : all;
  return (
    <>
      <Head title="Interviews" sub="Upcoming interviews you can see. To schedule one, open the candidate.">
        <Link className="tm-btn alt auto" href={sp.mine === "1" ? "/team/interviews/" : "/team/interviews/?mine=1"}>{sp.mine === "1" ? "Show all" : "Only mine"}</Link>
        {can(ctx, "report", "export") ? <a className="tm-btn alt auto" href="/api/team/export/?kind=interviews">Export CSV</a> : null}
      </Head>
      <Flash sp={sp} />
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>When (India time)</th><th>Candidate</th><th>How</th><th>Panel</th><th>Scorecards</th><th>What happens next</th></tr></thead><tbody>
          {rows.map((r) => { const past = r.i.startsAt < new Date(); const iAmOn = r.panel.some((p) => p.userId === ctx.userId); return (
            <tr key={r.i.id}>
              <td data-l="When"><b>{dDateTime(r.i.startsAt)}</b> <Status value={r.i.status} /></td>
              <td data-l="Candidate"><Link href={`/team/candidates/${r.app.id}/?tab=interviews`}>{r.cand.name}</Link><div className="tm-small tm-muted">{r.vac.title} · round {r.i.round}</div></td>
              <td data-l="How">{MODE_LABEL[r.i.mode] ?? r.i.mode}{r.i.meetingLink ? <> · <a href={r.i.meetingLink} target="_blank" rel="noreferrer noopener">Join</a></> : null}</td>
              <td data-l="Panel">{r.panel.map((p) => p.name).join(", ")}</td>
              <td data-l="Scorecards">{r.scorecardsDone} of {r.scorecardsTotal}</td>
              <td data-l="Next" className="tm-small">{past ? (iAmOn ? "Fill your scorecard" : "Panel fills scorecards; HR marks it completed") : "Attend the interview"}<div className="tm-muted">{past ? "Panel, then HR" : "Candidate and panel"}</div></td>
            </tr>); })}
        </tbody></table>) : <Empty>{T.empty.interviews}</Empty>}
    </>
  );
}
