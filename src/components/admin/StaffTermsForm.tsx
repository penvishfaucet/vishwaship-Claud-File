"use client";
import { startTransition, useActionState, useState } from "react";
import { EMPLOYMENT_TYPES, type JoiningTerms, ROLE_INFO, WEEKLY_OFF } from "@/lib/staff-joining";
import type { StaffFormState } from "@/server/staff-joining-actions";

type Props = {
  action: (s: StaffFormState, fd: FormData) => Promise<StaffFormState>;
  terms: JoiningTerms;
  /** % of freight every salesman gets (Sales Team rule), shown next to the commission fields. */
  freightPct: number;
  /** Add a new person: also name, email, mobile and roles. */
  add?: { roles: string[]; titles: Record<string, string>; role: string; mobileNeeded: boolean; /** Details to start with (a person who is registered again). */ person?: { name: string; email: string; mobile: string; extra: string[] } };
  /** Change the terms of this person. */
  userId?: string; signed?: boolean; sales?: boolean;
};
const grid = { display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,210px),1fr))", alignItems: "start" } as const;

/** Tick every kind of work this person does. The first ticked one is the main role. */
export function RolePicker({ roles, main, extra, onChange, lock }: { roles: string[]; main: string; extra: string[]; onChange: (main: string, extra: string[]) => void; lock?: boolean }) {
  const on = [main, ...extra].filter(Boolean);
  const toggle = (r: string) => {
    if (r === "owner") return onChange("owner", []);
    const next = on.includes(r) ? on.filter((x) => x !== r) : [...on.filter((x) => x !== "owner"), r];
    onChange(next[0] ?? "", next.slice(1));
  };
  return (
    <fieldset className="hr-roles" disabled={lock}>
      <legend className="small b">Roles (tick one or more: what this person can open)</legend>
      {main && <input type="hidden" name="role" value={main} />}{extra.map((r) => <input key={r} type="hidden" name="extra" value={r} />)}
      <div>{roles.map((r) => <label key={r} className={on.includes(r) ? "on" : ""}><input type="checkbox" checked={on.includes(r)} onChange={() => toggle(r)} /><span><b>{ROLE_INFO[r]?.label ?? r}{r === main && on.length > 1 ? " (main)" : ""}</b><small>{ROLE_INFO[r]?.info}</small></span></label>)}</div>
    </fieldset>
  );
}

/** Pay, leave and work terms printed in the agreement (Admin → Staff & Roles). What was typed stays when something has to be corrected. */
export function StaffTermsForm({ action, terms, freightPct, add, userId, signed, sales }: Props) {
  const [state, run, busy] = useActionState(action, undefined);
  const [role, setRole] = useState(add?.role ?? ""), [extra, setExtra] = useState<string[]>(add?.person?.extra ?? []);
  const [title, setTitle] = useState(add ? add.titles[add.role] ?? "" : terms.jobTitle);
  const isSales = add ? [role, ...extra].includes("sales") : !!sales || !!terms.rep;
  function pick(r: string, x: string[]) {
    // follow the main role only while the owner has not typed something of their own
    if (title === (add!.titles[role] ?? "")) setTitle(add!.titles[r] ?? "");
    setRole(r); setExtra(x);
  }
  const num = (name: keyof JoiningTerms, label: string, hint?: string) => (
    <div className="field"><label htmlFor={`st-${name}`}>{label}</label><input id={`st-${name}`} name={name} className="input" inputMode="numeric" defaultValue={String(terms[name] || (name === "salary" ? "" : 0))} />{hint && <span className="tiny muted">{hint}</span>}</div>
  );
  const rep = terms.rep ?? { sharePct: 0, bonus: 0, months: 3 };
  return (
    <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter); startTransition(() => run(fd)); }} className="col" style={{ gap: 14 }}>
      {userId && <input type="hidden" name="userId" value={userId} />}
      {add && <>
        <div style={grid}>
          <div className="field"><label htmlFor="st-name">Full name</label><input id="st-name" name="name" className="input" required maxLength={80} defaultValue={add.person?.name} placeholder="In English letters" /></div>
          <div className="field"><label htmlFor="st-email">Email (the joining mail goes here)</label><input id="st-email" name="email" type="email" className="input" required defaultValue={add.person?.email} /><span className="tiny muted">This is also the Login ID.</span></div>
          <div className="field"><label htmlFor="st-mobile">Mobile{add.mobileNeeded ? "" : " (for OTP login)"}</label><input id="st-mobile" name="mobile" className="input" inputMode="numeric" maxLength={14} required={add.mobileNeeded} defaultValue={add.person?.mobile} placeholder="10-digit mobile" /></div>
        </div>
        <RolePicker roles={add.roles} main={role} extra={extra} onChange={pick} />
      </>}
      <h3 className="hr-h">Job and salary</h3>
      <div style={grid}>
        <div className="field"><label htmlFor="st-title">Job title</label><input id="st-title" name="jobTitle" className="input" required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="field"><label htmlFor="st-type">Type of work</label><select id="st-type" name="employmentType" className="select" defaultValue={terms.employmentType}>{Object.entries(EMPLOYMENT_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="field"><label htmlFor="st-start">Joining date</label><input id="st-start" name="startDay" type="date" className="input" required defaultValue={terms.startDay} /></div>
        {num("salary", "Fixed salary per month (₹)", "Leave empty if there is only commission.")}
        {num("payDay", "Pay day (date of the next month)")}
      </div>
      {isSales && <>
        <h3 className="hr-h">Sales commission</h3>
        <input type="hidden" name="repOn" value="1" />
        <div style={grid}>
          <div className="field"><label htmlFor="st-share">Share of our profit on their customers (%)</label><input id="st-share" name="repShare" className="input" inputMode="decimal" defaultValue={String(rep.sharePct)} /></div>
          <div className="field"><label htmlFor="st-bonus">Bonus per new customer (₹)</label><input id="st-bonus" name="repBonus" className="input" inputMode="numeric" defaultValue={String(rep.bonus)} /><span className="tiny muted">Once, after the first delivered shipment.</span></div>
          <div className="field"><label htmlFor="st-months">For how many months per customer</label><input id="st-months" name="repMonths" className="input" inputMode="numeric" defaultValue={String(rep.months)} /></div>
        </div>
        <p className="tiny muted" style={{ margin: 0 }}>Every salesman also gets {freightPct}% of the freight (Sales Team → rule). The commission is written in the agreement and starts by itself when the person signs.</p>
      </>}
      <div className="field"><label htmlFor="st-comm">{isSales ? "Any other incentive (optional)" : "Commission / incentive (optional)"}</label>
        <textarea id="st-comm" name="commission" className="input" rows={2} maxLength={1200} defaultValue={terms.commission} placeholder="Written in the agreement as you type it. You pay this yourself with the salary." /></div>
      <h3 className="hr-h">Timing, leave and cuts</h3>
      <div style={grid}>
        <div className="field"><label htmlFor="st-from">Work starts at</label><input id="st-from" name="timeFrom" type="time" className="input" required defaultValue={terms.timeFrom} /></div>
        <div className="field"><label htmlFor="st-to">Work ends at</label><input id="st-to" name="timeTo" type="time" className="input" required defaultValue={terms.timeTo} /></div>
        <div className="field"><label htmlFor="st-off">Weekly off (paid)</label><select id="st-off" name="weeklyOff" className="select" defaultValue={terms.weeklyOff}>{WEEKLY_OFF.map((d) => <option key={d}>{d}</option>)}</select></div>
        {num("freeLeaves", "Free leaves per month", "Further absent days cut one day's salary each.")}
        <div className="field"><label htmlFor="st-late">Late coming / early going</label><select id="st-late" name="lateCut" className="select" defaultValue={terms.lateCut ? "1" : "0"}><option value="1">Cut for the time missed (hourly rate)</option><option value="0">No cut</option></select></div>
        {num("graceMinutes", "Late minutes allowed", "Up to this many minutes late is not cut.")}
      </div>
      <details open={!add || undefined}>
        <summary className="small b" style={{ cursor: "pointer" }}>Place of work, probation, notice and other terms</summary>
        <div style={{ ...grid, marginTop: 10 }}>
          <div className="field"><label htmlFor="st-place">Place of work</label><input id="st-place" name="workPlace" className="input" required maxLength={160} defaultValue={terms.workPlace} /></div>
          {num("probationMonths", "Probation (months)", "0 = no probation")}
          {num("probationNoticeDays", "Notice in probation (days)")}
          {num("noticeDays", "Notice after that (days)")}
        </div>
        <div className="field" style={{ marginTop: 10 }}><label htmlFor="st-other">Other terms (optional)</label><textarea id="st-other" name="other" className="input" rows={2} maxLength={1200} defaultValue={terms.other} /></div>
      </details>
      {state?.error && <p className="err small" role="alert" style={{ margin: 0 }}>{state.error}</p>}
      <div className="row wrap" style={{ gap: 8 }}>
        {add ? <button className="btn btn-orange" disabled={busy || !role}>{busy ? "Adding…" : "Add and send joining mail"}</button> : <>
          <button className="btn btn-orange" name="then" value="send" disabled={busy}>{busy ? "Saving…" : signed ? "Save new terms and send for signing" : "Save and send mail"}</button>
          <button className="btn btn-outline" name="then" value="save" disabled={busy}>Only save</button>
        </>}
      </div>
    </form>
  );
}

/** Change the roles of a person who is already in. They sign in again afterwards. */
export function StaffRoleForm({ action, userId, roles, current }: { action: (fd: FormData) => Promise<void>; userId: string; roles: string[]; current: string[] }) {
  const [on, setOn] = useState({ main: current[0] ?? "", extra: current.slice(1) });
  return (
    <form action={action} className="col" style={{ gap: 10 }}>
      <input type="hidden" name="id" value={userId} /><input type="hidden" name="op" value="role" /><input type="hidden" name="back" value="card" />
      <RolePicker roles={roles} main={on.main} extra={on.extra} onChange={(main, extra) => setOn({ main, extra })} />
      <div><button className="btn btn-navy" disabled={!on.main}>Save roles</button> <span className="tiny muted">They have to log in again.</span></div>
    </form>
  );
}
