import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Next, Status, dDate, dDateTime } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { backupNowAction, candidateDataRemoveAction, dataSettingsSaveAction } from "@/server/team/owner-actions";
import { dataSettings, exportLogList } from "@/server/team/owner/exports";
import { backupOverview, retentionOverview } from "@/server/team/owner/retention";
import { requireTeam } from "@/server/team/session";

const size = (b: number | null) => (b == null ? "No backup" : b > 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const back = "/team/admin/data/";

export default async function DataPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("data", "view");
  const edit = can(ctx, "data", "edit");
  const [b, r, s, log] = [await backupOverview(ctx), await retentionOverview(ctx), await dataSettings(), await exportLogList(ctx, 100)];
  return (
    <>
      <Head title="Data and downloads" sub="Backups, how long personal data is kept, and who downloaded what." />
      <Flash sp={sp} />

      <section className="tm-card" aria-labelledby="h-bk"><h2 id="h-bk">Backups</h2>
        <p>The whole database is copied every night, encrypted, and kept for 30 days in separate storage. This includes everything in the team portal.</p>
        {b.error ? <div className="tm-flash err" role="alert">The backup storage could not be read just now: {b.error}</div> : null}
        {!b.error && b.missingToday ? <div className="tm-flash err" role="note">There is no backup for today yet. {b.last ? `The last one is from ${b.last.day}.` : "No backup was found in the last 7 days."}</div> : null}
        {!b.error && !b.missingToday ? <div className="tm-flash ok" role="status">Today&rsquo;s backup exists.</div> : null}
        <table className="tm-table"><thead><tr><th>Day</th><th>Backup</th></tr></thead><tbody>
          {b.days.map((d) => <tr key={d.day}><td data-l="Day">{d.day}</td><td data-l="Backup"><Status value={d.bytes == null ? "rejected" : "approved"} label={size(d.bytes)} /></td></tr>)}
        </tbody></table>
        <p className="tm-small tm-muted">Files are stored on: {b.storage === "s3" ? "private cloud storage" : "this computer's disk (development only)"}. Uploaded documents (CVs, KYC, payslips) live in that storage and are not inside the database backup.</p>
        <Next next="Bringing data back from a backup is done by the technical person with the written steps in the runbook, never from this screen" owner="Super Admin" />
        {edit ? <form action={backupNowAction}><Back value={back} /><button className="tm-btn alt auto" type="submit">Make today&rsquo;s backup now</button></form> : null}
      </section>

      <section className="tm-card" aria-labelledby="h-keep"><h2 id="h-keep">How long personal data is kept</h2>
        <p>Declined and withdrawn candidates are kept for <b>{r.keepDays} days</b> after the last change, then they are due for removal. Change the number under <Link href="/team/admin/settings/">Hiring settings</Link>. Nothing is removed by itself.</p>
        {r.dueTotal ? <>
          <div className="tm-flash err" role="note">{r.dueTotal} {r.dueTotal === 1 ? "candidate is" : "candidates are"} due for removal (no change since before {r.cutoffDay}).</div>
          <ul className="tm-time">{r.sample.map((c) => <li key={c.candidateId}><b>{c.name}</b><div className="tm-small tm-muted">{c.applications} {c.applications === 1 ? "application" : "applications"} · last change {dDate(c.lastChange)}</div></li>)}</ul>
          {r.dueTotal > r.sample.length ? <p className="tm-small tm-muted">Showing the oldest {r.sample.length}.</p> : null}
          {ctx.isSuperAdmin ? <form action={candidateDataRemoveAction}><Back value={back} />
            <p><b>What removal does:</b> blanks the name, email, mobile and city; deletes the CV, joining documents and offer letters; deletes internal notes. It keeps the fact that an application existed and how it ended, so hiring numbers stay correct.</p>
            <Field label="Reason" hint="Kept in the audit log."><input type="text" name="reason" required minLength={10} maxLength={500} placeholder={`For example: past the ${r.keepDays}-day keeping period`} /></Field>
            <label className="tm-check"><input type="checkbox" name="sure" value="yes" required /> I understand this cannot be undone.</label>
            <Next next="You will be asked to confirm it is you. Up to 200 people are removed at a time" owner="Super Admin" />
            <button className="tm-btn auto" type="submit">Remove their personal data</button>
          </form> : <p className="tm-muted">Only the Super Admin can remove personal data.</p>}
        </> : <div className="tm-flash ok" role="status">Nobody is due for removal today.</div>}
        {r.runs.length ? <><h3>Earlier removals</h3><ul className="tm-time">{r.runs.map((x) => <li key={x.id}><b>{x.counts.candidates ?? 0} candidates</b>, {x.counts.files ?? 0} files, {x.counts.notes ?? 0} notes<div className="tm-small tm-muted">{dDateTime(x.createdAt)} · {x.by} · {x.reason}</div></li>)}</ul></> : null}
        <p className="tm-small tm-muted">Employee records, payroll, approvals and the audit log are not removed by this page. The law requires many of them to be kept for years; ask your accountant before deleting any.</p>
      </section>

      <section className="tm-card" aria-labelledby="h-lim"><h2 id="h-lim">Download limits</h2>
        <p>A download can never hold more than the person can see on screen. Salary, KYC and bank details are never in a download.</p>
        {edit ? <form action={dataSettingsSaveAction}><Back value={back} />
          <div className="tm-row">
            <Field label="Downloads a person may make in a day"><input type="number" name="exportsPerDay" min={1} max={200} defaultValue={s.exportsPerDay} required /></Field>
            <Field label="Most rows in one file"><input type="number" name="exportMaxRows" min={100} max={50000} defaultValue={s.exportMaxRows} required /></Field>
          </div>
          <button className="tm-btn alt auto" type="submit">Save limits</button></form>
          : <p className="tm-muted">{s.exportsPerDay} downloads a day for each person; at most {s.exportMaxRows.toLocaleString("en-IN")} rows in a file.</p>}
      </section>

      <section className="tm-card" aria-labelledby="h-log"><h2 id="h-log">Download log</h2>
        {log.length ? <table className="tm-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Rows</th><th>Result</th></tr></thead><tbody>
          {log.map((e) => <tr key={e.id}><td data-l="When">{dDateTime(e.createdAt)}</td><td data-l="Who">{e.name}</td><td data-l="What">{e.label}{Object.keys(e.filters).length ? <div className="tm-small tm-muted">{Object.entries(e.filters).map(([k, v]) => `${k}: ${v}`).join(", ")}</div> : null}</td><td data-l="Rows">{e.rowCount}{e.truncated ? " (cut at the limit)" : ""}</td>
            <td data-l="Result"><Status value={e.outcome === "downloaded" ? "approved" : "rejected"} label={e.outcome === "downloaded" ? "Downloaded" : "Refused: daily limit"} /></td></tr>)}
        </tbody></table> : <Empty>No downloads yet.</Empty>}
        <p className="tm-small tm-muted">Showing the latest {log.length}. Every download is also in the audit log, which cannot be edited.</p>
      </section>
    </>
  );
}
