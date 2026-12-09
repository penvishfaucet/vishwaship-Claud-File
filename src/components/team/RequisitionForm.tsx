import { ChoiceButton } from "@/components/team/ChoiceButton";
import { Field } from "@/components/team/ui";
import { reqSaveAction } from "@/server/team/actions";
import { EMPLOYMENT_LABEL, EMPLOYMENT_TYPES } from "@/server/team/hiring/requisitions";

type Req = { id: string; departmentId: string; title: string; headcount: number; jobDescription: string; employmentType: string; location: string; reportingManagerId: string | null; bandMinPaise: number | null; bandMaxPaise: number | null; urgency: string; targetDate: Date | null };
/** Hiring request form. Three short groups; "Save draft" keeps unfinished work. Salary band shows only to people allowed to see salary. */
export function RequisitionForm({ r, departments, managers, showBand }: { r?: Req; departments: Array<{ id: string; name: string }>; managers: Array<{ id: string; name: string }>; showBand: boolean }) {
  const rs = (p: number | null | undefined) => (p == null ? "" : String(Math.round(p / 100)));
  return (
    <form action={reqSaveAction} className="tm-card">
      {r ? <input type="hidden" name="id" value={r.id} /> : null}
      <input type="hidden" name="back" value={r ? `/team/openings/${r.id}/` : "/team/openings/new/"} />
      <h2>1. The role</h2>
      <div className="tm-grid">
        <Field label="Role title"><input type="text" name="title" defaultValue={r?.title} required maxLength={120} /></Field>
        <Field label="Department"><select name="departmentId" defaultValue={r?.departmentId} required>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        <Field label="How many people"><input type="number" name="headcount" min={1} max={200} defaultValue={r?.headcount ?? 1} required /></Field>
        <Field label="Employment type"><select name="employmentType" defaultValue={r?.employmentType ?? "permanent"}>{EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_LABEL[t]}</option>)}</select></Field>
        <Field label="Location"><input type="text" name="location" defaultValue={r?.location} maxLength={120} /></Field>
        <Field label="Reports to"><select name="reportingManagerId" defaultValue={r?.reportingManagerId ?? ""}><option value="">Choose a manager</option>{managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
      </div>
      <h2>2. The work</h2>
      <Field label="Job description" hint="What the person will do, and what you are looking for. Candidates see this."><textarea name="jobDescription" defaultValue={r?.jobDescription} maxLength={8000} rows={6} /></Field>
      <h2>3. Timing{showBand ? " and pay band" : ""}</h2>
      <div className="tm-grid">
        <Field label="Urgency"><select name="urgency" defaultValue={r?.urgency ?? "normal"}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></Field>
        <Field label="Target joining date"><input type="date" name="targetDate" defaultValue={r?.targetDate ? r.targetDate.toISOString().slice(0, 10) : ""} /></Field>
        {showBand ? <>
          <Field label="Pay band minimum (₹ per year)" hint="Offers outside the band need a written reason."><input type="text" inputMode="numeric" name="bandMin" defaultValue={rs(r?.bandMinPaise)} /></Field>
          <Field label="Pay band maximum (₹ per year)"><input type="text" inputMode="numeric" name="bandMax" defaultValue={rs(r?.bandMaxPaise)} /></Field>
        </> : null}
      </div>
      <div className="tm-row">
        <ChoiceButton className="tm-btn" name="then" value="submit">Save and send for approval</ChoiceButton>
        <ChoiceButton className="tm-btn alt" name="then" value="draft">Save draft</ChoiceButton>
      </div>
    </form>
  );
}
