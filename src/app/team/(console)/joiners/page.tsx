import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status, dDate } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { listDepartments } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";
import { signupLinkCreateAction } from "@/server/team/signup-actions";
import { LINK_DAYS, listSignups, SECTIONS } from "@/server/team/signup/service";
import { SIGNUP_STATUS } from "@/lib/team/signup-status";

export default async function Joiners({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("staff_signup", "view");
  const [rows, deps] = [await listSignups(ctx), await listDepartments()];
  const waiting = rows.filter((r) => r.status === "submitted").length;
  return (
    <>
      <Head title="Staff sign-up links" sub="Send a new person one link. They confirm their mobile, fill in their details, upload documents and sign the staff agreement. You then approve with salary and timing." />
      <Flash sp={sp} />
      {waiting ? <p className="tm-flash ok" role="status"><b>{waiting}</b> {waiting === 1 ? "form is" : "forms are"} waiting for approval.</p> : null}
      {can(ctx, "staff_signup", "create") ? (
        <details className="tm-card" open={!rows.length}><summary><b>Send a new sign-up link</b></summary>
          <form action={signupLinkCreateAction}><Back value="/team/joiners/" />
            <Field label="Person's name"><input type="text" name="name" required maxLength={120} /></Field>
            <Field label="Person's email" hint="The joining email from Vishwaship, with a button to the form, goes here as soon as you press the button below. Leave it empty only if you will send the link yourself on WhatsApp."><input type="email" name="email" maxLength={160} /></Field>
            <Field label="Mobile number (optional)"><input type="tel" name="mobile" maxLength={10} inputMode="numeric" /></Field>
            <Field label="Role (optional)" hint="You confirm the role when you approve."><input type="text" name="jobTitle" maxLength={80} placeholder="For example: Sales Executive" /></Field>
            <Field label="Department (optional)"><select name="departmentId" defaultValue=""><option value="">Decide when approving</option>{deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
            <Field label="Kind of employment"><select name="employmentType" defaultValue="permanent"><option value="permanent">Permanent</option><option value="contract">Contract</option><option value="part_time">Part time</option><option value="intern">Intern</option></select></Field>
            <p className="tm-small tm-muted"><b>What happens next:</b> you get a link to copy and send (WhatsApp or email). It works for {LINK_DAYS} days and only for this person.</p>
            <button className="tm-btn auto" type="submit">Make the link and send email</button>
          </form>
        </details>) : null}
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>Person</th><th>Status</th><th>Progress</th><th>What happens next</th><th>Last change</th></tr></thead><tbody>
          {rows.map((r) => { const st = SIGNUP_STATUS[r.status] ?? SIGNUP_STATUS.draft; return (
            <tr key={r.id}>
              <td data-l="Person"><Link href={`/team/joiners/${r.id}/`}><b>{r.name}</b></Link><div className="tm-small tm-muted">{r.ref}{r.jobTitle ? ` · ${r.jobTitle}` : ""}{r.department ? ` · ${r.department}` : ""}</div></td>
              <td data-l="Status"><Status value={st.tone} label={st.label} /></td>
              <td data-l="Progress" className="tm-small">{r.mobileVerified ? "Mobile confirmed" : "Mobile not confirmed"} · {r.sections} of {SECTIONS.length} parts · {r.signed ? "agreement signed" : "not signed"}</td>
              <td data-l="Next" className="tm-small">{st.next}</td>
              <td data-l="Last change">{dDate(r.updatedAt)}</td>
            </tr>); })}
        </tbody></table>
      ) : <Empty>No sign-up links yet. Send the first one above.</Empty>}
    </>
  );
}
