import Link from "next/link";
import { Empty, Flash, Head, Status } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { kycQueue } from "@/server/team/hiring/kyc";
import { requireTeam } from "@/server/team/session";

export default async function Onboarding({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("kyc", "view");
  const rows = await kycQueue(ctx);
  const stage = (r: (typeof rows)[number]): [string, string, string, string] =>
    r.employee?.status === "active" ? ["active", `Joined as ${r.employee.employeeCode}`, "First-week checklist", "Manager"]
    : r.employee?.status === "no_show" ? ["no_show", "Did not join", "Nothing more", "—"]
    : r.kyc.allRequiredVerified ? ["verified", "Documents verified", "Confirm joining and activate", "HR Manager"]
    : r.kyc.pendingReview ? ["submitted", `${r.kyc.pendingReview} document(s) to check`, "Verify or ask for a correction", "HR"]
    : ["requested", "Waiting for the candidate", "Candidate uploads documents (reminders go out automatically)", "Candidate"];
  return (
    <>
      <Head title="KYC & Onboarding" sub="People who have signed their offer. Documents are collected only after signing." />
      <Flash sp={sp} />
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>Person</th><th>Role</th><th>Stage</th><th>What happens next</th></tr></thead><tbody>
          {rows.map((r) => { const [v, label, next, owner] = stage(r); return (
            <tr key={r.app.id}>
              <td data-l="Person"><Link href={`/team/candidates/${r.app.id}/?tab=documents`}><b>{r.cand.name}</b></Link><div className="tm-small tm-muted">{r.app.referenceId}</div></td>
              <td data-l="Role">{r.vac.title}</td>
              <td data-l="Stage"><Status value={v} label={label} /></td>
              <td data-l="Next" className="tm-small">{next}<div className="tm-muted">{owner}</div></td>
            </tr>); })}
        </tbody></table>) : <Empty>{T.empty.onboarding}</Empty>}
    </>
  );
}
