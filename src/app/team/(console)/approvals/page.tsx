import { ChoiceButton } from "@/components/team/ChoiceButton";
import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { roleLabel } from "@/lib/team/permissions";
import { T } from "@/lib/team/strings";
import { approvalDecideAction } from "@/server/team/actions";
import { approvalQueue } from "@/server/team/approvals";
import { requireTeam } from "@/server/team/session";
import { staffDirectory } from "@/server/team/org";
import "@/server/team/hiring/offers";
import "@/server/team/hiring/requisitions";

const KIND: Record<string, string> = { headcount: "Headcount", compensation: "Offer and pay", exception: "Exception", joining: "Joining", leave: "Leave", staffing: "Add Staff" };
export default async function Approvals({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; view?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("approval", "view");
  const all = await approvalQueue(ctx, sp.view === "history" ? "all" : "pending");
  const rows = sp.view === "mine" ? all.filter((a) => a.mine) : all;
  const people = await staffDirectory();
  const name = (id: string | null) => people.find((p) => p.id === id)?.name ?? "—";
  const link = (a: (typeof rows)[number]) => (a.recordType === "requisition" ? `/team/openings/${a.recordId}/` : a.recordType === "staffing_request" ? `/team/staffing/${a.recordId}/` : a.recordType === "leave_request" && !a.mine ? "/team/leave/?view=team" : null);
  return (
    <>
      <Head title="Approvals" sub="One queue for headcount, offers, leave, transfers and exceptions. Nobody can approve their own request.">
        <Link className="tm-btn alt auto" href="/team/approvals/">Waiting</Link><Link className="tm-btn alt auto" href="/team/approvals/?view=mine">I asked for</Link><Link className="tm-btn alt auto" href="/team/approvals/?view=history">History</Link>
      </Head>
      <Flash sp={sp} />
      {!rows.length ? <Empty>{T.empty.approvals}</Empty> : rows.map((a) => (
        <section className="tm-card" key={a.id}>
          <div className="tm-head" style={{ marginBottom: 6 }}><h2>{a.title}</h2><div className="tm-row"><Status value="ok" label={KIND[a.kind] ?? a.kind} /><Status value={a.status} /></div></div>
          <dl className="tm-dl"><dt>Asked by</dt><dd>{name(a.requestedBy)} on {dDateTime(a.createdAt)}</dd><dt>Decides</dt><dd>{a.ownerUserId ? name(a.ownerUserId) : roleLabel(a.ownerRole)}</dd><dt>Due</dt><dd>{dDateTime(a.dueAt)}{a.status === "pending" && a.dueAt && a.dueAt < new Date() ? <> <Status value="rejected" label="Overdue" /></> : null}</dd>
            {a.summary ? <><dt>Details</dt><dd style={{ whiteSpace: "pre-wrap" }}>{a.summary}</dd></> : null}
            {a.status !== "pending" ? <><dt>Decision</dt><dd>{name(a.decidedBy)} · {dDateTime(a.decidedAt)}{a.reason ? ` · ${a.reason}` : ""}</dd></> : null}</dl>
          {link(a) ? <p><Link href={link(a)!}>Open the record</Link></p> : null}
          {a.status === "pending" && a.canDecide ? (
            <form action={approvalDecideAction} style={{ marginTop: 8 }}><input type="hidden" name="id" value={a.id} /><Back value="/team/approvals/" />
              <Field label="Note" hint="Needed when you send it back or reject. Approving an offer asks you to confirm it is you."><input type="text" name="reason" maxLength={500} /></Field>
              <div className="tm-row"><ChoiceButton className="tm-btn" name="decision" value="approved">Approve</ChoiceButton><ChoiceButton className="tm-btn alt" name="decision" value="changes_requested">Send back for changes</ChoiceButton><ChoiceButton className="tm-btn danger" name="decision" value="rejected">Reject</ChoiceButton></div>
            </form>) : a.status === "pending" ? <p className="tm-small tm-muted">{a.mine ? "You asked for this, so someone else must decide." : a.blocked ?? "Waiting for the approver."}</p> : null}
        </section>))}
    </>
  );
}
