import Link from "next/link";
import { Empty, Flash, Head, Status, dDate } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { listOffers } from "@/server/team/hiring/offers";
import { requireTeam } from "@/server/team/session";

const STATUSES = ["draft", "pending_approval", "approved", "sent", "accepted", "declined", "expired", "revoked"];
const NEXT: Record<string, [string, string]> = { draft: ["Send for approval", "HR Manager"], pending_approval: ["Approve or send back", "Super Admin"], approved: ["Send to the candidate", "HR"], sent: ["Accept or decline from the secure link", "Candidate"],
  accepted: ["Documents, then joining", "Candidate, then HR"], declined: ["New offer or close", "HR Manager"], expired: ["New offer or close", "HR Manager"], revoked: ["Nothing more for this version", "—"] };

export default async function Offers({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; status?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("offer", "view");
  const rows = await listOffers(ctx, { status: sp.status });
  return (
    <>
      <Head title="Offers" sub="Pay is never shown in this list. Open the candidate to work on an offer." />
      <Flash sp={sp} />
      <form className="tm-card tm-row" method="get"><select name="status" defaultValue={sp.status ?? ""} aria-label="Status" style={{ maxWidth: 260 }}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</select><button className="tm-btn alt auto" type="submit">Filter</button></form>
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>Candidate</th><th>Offer</th><th>Status</th><th>What happens next</th><th>Valid until</th></tr></thead><tbody>
          {rows.map(({ o, app, candidateName }) => (
            <tr key={o.id}>
              <td data-l="Candidate"><Link href={`/team/candidates/${app.id}/?tab=offer`}><b>{candidateName}</b></Link><div className="tm-small tm-muted">{app.referenceId}</div></td>
              <td data-l="Offer">{o.jobTitle}<div className="tm-small tm-muted">Version {o.version}{o.outOfBand ? " · outside pay band" : ""}</div></td>
              <td data-l="Status"><Status value={o.status} /></td>
              <td data-l="Next" className="tm-small">{NEXT[o.status]?.[0]}<div className="tm-muted">{NEXT[o.status]?.[1]}</div></td>
              <td data-l="Valid until">{dDate(o.expiresAt)}</td>
            </tr>))}
        </tbody></table>) : <Empty>{T.empty.offers}</Empty>}
    </>
  );
}
