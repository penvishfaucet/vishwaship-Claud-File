import Link from "next/link";
import { roleLabel } from "@/lib/team/permissions";
import { Back, Field, Flash, Head, Status, Tabs, dDate, dDateTime } from "@/components/team/ui";
import { requireTeam } from "@/server/team/session";
import { payslipOpenAction, policyAckAction, requestCreateAction } from "@/server/team/work-actions";
import { policyStatus } from "@/server/team/work/onboarding";
import { myPayslips, myProfile, myRequests, REQUEST_KINDS } from "@/server/team/work/selfservice";

const TABS = [{ key: "profile", label: "Profile" }, { key: "policies", label: "Policies" }, { key: "requests", label: "Requests to HR" }, { key: "payslips", label: "Payslips" }];
const RTONE: Record<string, string> = { open: "pending", in_progress: "on_hold", done: "approved", declined: "rejected" };
const RLABEL: Record<string, string> = { open: "With HR", in_progress: "HR is working on it", done: "Done", declined: "Declined" };
const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });

/** Employee self-service: my profile, policies, requests to HR and payslips. Only the person's own data is ever shown here. */
export default async function Me({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; tab?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam();
  const tab = TABS.some((t) => t.key === sp.tab) ? sp.tab! : "profile";
  const p = await myProfile(ctx);
  const e = p.employee;
  const policies = tab === "policies" ? await policyStatus(e?.status === "active" ? e.id : null) : [];
  const requests = tab === "requests" ? await myRequests(ctx.userId) : [];
  const payslips = tab === "payslips" ? await myPayslips(ctx.userId) : [];
  return (
    <>
      <Head title="My profile" sub="Your own details, policies, requests and payslips." />
      <Flash sp={sp} />
      <Tabs base="/team/me/" tabs={TABS} current={tab} />
      {tab === "profile" ? (
        <section className="tm-card" aria-labelledby="h-p"><h2 id="h-p">{p.user?.name}</h2>
          <dl className="tm-dl">
            <dt>Employee code</dt><dd>{e?.employeeCode ?? "Not set up yet"}</dd><dt>Role</dt><dd>{e?.jobTitle || "—"}</dd><dt>Department</dt><dd>{p.department ?? "—"}</dd><dt>Reports to</dt><dd>{p.managerName ?? "—"}</dd>
            <dt>Joined</dt><dd>{dDate(e?.joinedAt ?? e?.startDate)}</dd><dt>Work location</dt><dd>{e?.location || "—"}</dd><dt>Email</dt><dd>{p.user?.email ?? "—"}</dd><dt>Mobile</dt><dd>{p.user?.mobile ?? "—"}</dd>
            <dt>Portal access</dt><dd>{p.roles.map(roleLabel).join(", ")}</dd>
          </dl>
          <p className="tm-small tm-muted">Something wrong here? <Link href="/team/me/?tab=requests">Ask HR to correct it</Link>. <Link href="/team/attendance/">Attendance</Link> · <Link href="/team/leave/">Leave</Link></p>
        </section>) : null}
      {policies.map((pol) => (
        <section className="tm-card" key={pol.key}>
          <div className="tm-head" style={{ marginBottom: 6 }}><h2>{pol.name}</h2>{pol.acceptedAt ? <Status value="approved" label={`Acknowledged ${dDate(pol.acceptedAt)}`} /> : <Status value="pending" label="Please acknowledge" />}</div>
          <details className="tm-more" open={!pol.acceptedAt}><summary>Read the policy</summary><p className="tm-small" style={{ whiteSpace: "pre-wrap" }}>{pol.body}</p></details>
          {!pol.acceptedAt && e?.status === "active" && !ctx.preview ? <form action={policyAckAction}><input type="hidden" name="key" value={pol.key} /><Back value="/team/me/?tab=policies" /><label className="tm-check"><input type="checkbox" name="agree" required />I have read and understood this policy.</label><button className="tm-btn auto" type="submit">Acknowledge</button></form> : null}
        </section>))}
      {tab === "requests" ? (
        <>
          {!ctx.preview ? <section className="tm-card" aria-labelledby="h-r"><h2 id="h-r">Ask HR for something</h2>
            <form action={requestCreateAction}><Back value="/team/me/?tab=requests" />
              <div className="tm-row"><Field label="What do you need"><select name="kind" required>{REQUEST_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></Field><Field label="In one line"><input type="text" name="subject" required maxLength={200} /></Field></div>
              <Field label="Details" hint="Optional. Do not write bank or ID numbers here."><textarea name="details" rows={3} maxLength={4000} /></Field>
              <button className="tm-btn auto" type="submit">Send to HR</button>
            </form></section> : null}
          <section className="tm-card" aria-labelledby="h-rl"><h2 id="h-rl">My requests</h2>
            {requests.length ? <ul className="tm-time">{requests.map((r) => <li key={r.id}><b>{r.subject}</b> <Status value={RTONE[r.status]} label={RLABEL[r.status]} /><div className="tm-small tm-muted">{dDateTime(r.createdAt)}{r.details ? ` · ${r.details}` : ""}</div>{r.response ? <div className="tm-small"><b>HR:</b> {r.response}</div> : null}</li>)}</ul> : <p className="tm-muted">You have not sent any request.</p>}
          </section>
        </>) : null}
      {tab === "payslips" ? (
        <section className="tm-card" aria-labelledby="h-s"><h2 id="h-s">My payslips</h2>
          {payslips.length ? <ul className="tm-time">{payslips.map((s) => <li key={s.id}><form action={payslipOpenAction} className="tm-row"><input type="hidden" name="id" value={s.id} /><Back value="/team/me/?tab=payslips" /><span style={{ flex: "1 1 180px" }}><b>{monthName(s.period)}</b> <span className="tm-small tm-muted">· added {dDate(s.createdAt)}</span></span><button className="tm-btn sm alt" type="submit">Open</button></form></li>)}</ul> : <p className="tm-muted">No payslips yet. Finance adds them here each month.</p>}
          <p className="tm-small tm-muted">Only you and authorised Finance staff can open your payslips. Every opening is recorded.</p>
        </section>) : null}
    </>
  );
}
