import { Back, Field, Flash, Head } from "@/components/team/ui";
import { settingsSaveAction } from "@/server/team/actions";
import { listKycRequirements } from "@/server/team/hiring/kyc";
import { requireTeam } from "@/server/team/session";
import { hiringSettings } from "@/server/team/settings";

export default async function Settings({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  await requireTeam("permission", "edit");
  const [s, docs] = [await hiringSettings(), await listKycRequirements()];
  return (
    <>
      <Head title="Hiring settings" sub="Timings used across hiring. Changes are recorded in the audit log." />
      <Flash sp={sp} />
      <form action={settingsSaveAction} className="tm-card"><Back value="/team/admin/settings/" />
        <div className="tm-grid">
          <Field label="Offer is valid for (days)"><input type="number" name="offerValidDays" min={1} max={60} defaultValue={s.offerValidDays} required /></Field>
          <Field label="Offer link works for (days)"><input type="number" name="offerLinkDays" min={1} max={60} defaultValue={s.offerLinkDays} required /></Field>
          <Field label="Approvals are due within (hours)"><input type="number" name="approvalDueHours" min={1} max={720} defaultValue={s.approvalDueHours} required /></Field>
          <Field label="Keep declined or withdrawn candidates for (days)" hint="After this the data is due for deletion. Deletion is a manual, approved step (see the report)."><input type="number" name="candidateRetentionDays" min={30} max={3650} defaultValue={s.candidateRetentionDays} required /></Field>
        </div>
        <button className="tm-btn auto" type="submit">Save settings</button>
      </form>
      <section className="tm-card"><h2>Joining documents asked after an offer is signed</h2>
        <ul className="tm-time">{docs.map((d) => <li key={d.id}><b>{d.name}</b> {d.required ? "" : "(optional)"}<div className="tm-small tm-muted">{d.help}{d.maskNumber ? " Only the last 4 digits of the number are kept on screen." : ""}</div></li>)}</ul>
        <p className="tm-small tm-muted">Every offer and every payroll release needs the Super Admin’s approval. Offers outside the pay band also need a written reason.</p>
      </section>
    </>
  );
}
