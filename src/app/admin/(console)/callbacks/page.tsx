import Link from "next/link";
import { revalidatePath } from "next/cache";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { callbackBoard, workCallback } from "@/server/callbacks";
import { guaranteeBoard } from "@/server/pickup-guarantee";
import { callTopicLabel, type GuaranteeStatus } from "@/lib/pickup-guarantee";

async function work(fd: FormData) {
  "use server";
  const s = await requireStaff("tickets.write");
  await workCallback({ id: String(fd.get("id")), staffId: s.userId, action: fd.get("action") === "no_answer" ? "no_answer" : "spoke", result: String(fd.get("result") ?? "") });
  revalidatePath("/admin/callbacks/");
}

const when = (d: Date | null) => d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—";
const STATE: Partial<Record<GuaranteeStatus, { label: string; cls: string }>> = {
  needs_team: { label: "Call the courier", cls: "c-failed" }, needs_choice: { label: "Old one cancelled, new one not booked", cls: "c-failed" },
  asked: { label: "Waiting for the customer", cls: "c-pending" }, picked_said: { label: "Customer says collected, no scan", cls: "c-pending" },
  switching: { label: "Changing the courier", cls: "c-pending" }, switched: { label: "Courier changed", cls: "c-active" },
};
const URGENT = ["needs_team", "needs_choice"];

/** "Call me" requests and missed pickups (owner 2026-12-17). */
export default async function Callbacks() {
  const st = await requireStaff("tickets.read");
  const write = can(st.role, "tickets.write");
  const [{ open, done }, board] = await Promise.all([callbackBoard(), guaranteeBoard()]);
  const now = new Date();
  const pickups = [...board].sort((a, b) => Number(URGENT.includes(b.g.status)) - Number(URGENT.includes(a.g.status)));
  return (
    <>
      <div className="page-h"><div><h1>Call-backs &amp; Missed Pickups</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Customers who asked for a call (call within 2 working hours), and parcels the courier did not collect.</p></div></div>
      <section className="card p0">
        <h2 className="b small card-h" style={{ margin: 0 }}>Call these customers ({open.length})</h2>
        {open.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No calls waiting.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Call by</th><th>Customer</th><th>Mobile</th><th>About</th><th>Tries</th><th /></tr></thead>
            <tbody>{open.map(({ c, customer, orderNumber }) => (
              <tr key={c.id}>
                <td className="small"><b className={c.dueAt < now ? "t-debit" : undefined}>{when(c.dueAt)}</b>{c.dueAt < now && <div className="tiny t-debit">Late</div>}</td>
                <td className="small"><Link className="link-navy" href={`/admin/customers/${c.orgId}/`}>{customer}</Link><div className="tiny muted">{c.name}</div></td>
                <td className="small"><a className="link-navy b" href={`tel:+91${c.mobile}`}>{c.mobile}</a></td>
                <td className="small">{callTopicLabel(c.topic)}{orderNumber && ` · ${orderNumber}`}{c.note && <div className="tiny muted">{c.note}</div>}</td>
                <td className="small">{c.tries}</td>
                <td>{write && <form action={work} className="row wrap" style={{ gap: 6 }}>
                  <input type="hidden" name="id" value={c.id} />
                  <label className="sr-only" htmlFor={`r-${c.id}`}>What was decided</label><input id={`r-${c.id}`} className="input" name="result" maxLength={500} placeholder="What was decided" style={{ minWidth: 160 }} />
                  <button className="btn btn-sm btn-orange" name="action" value="spoke">Spoke, close</button>
                  <button className="btn btn-sm btn-outline" name="action" value="no_answer">No answer</button>
                </form>}</td>
              </tr>
            ))}</tbody></table></div>
        )}
      </section>
      <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>Missed pickups</h2>
        {pickups.length === 0 ? <p className="small muted" style={{ padding: 16 }}>None yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Status</th><th>Order</th><th>Customer</th><th>Courier</th><th>Asked</th><th>Note</th></tr></thead>
            <tbody>{pickups.map(({ g, orderNumber, customer, courier, awb }) => (
              <tr key={g.id}>
                <td><span className={`chip ${STATE[g.status]?.cls ?? "c-draft"}`}>{STATE[g.status]?.label ?? g.status}</span></td>
                <td className="small">{orderNumber}</td>
                <td className="small"><Link className="link-navy" href={`/admin/customers/${g.orgId}/`}>{customer}</Link></td>
                <td className="small">{courier}<div className="mono tiny muted">{awb}</div></td>
                <td className="small">{g.asks ? `${g.asks}× · ${when(g.askedAt)}` : "—"}</td>
                <td className="small">{g.status === "switched" && g.backupName ? `Backup chosen: ${g.backupName}` : g.note}</td>
              </tr>
            ))}</tbody></table></div>
        )}
      </section>
      {done.length > 0 && <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>Calls done</h2>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Done</th><th>Customer</th><th>About</th><th>What was decided</th></tr></thead>
          <tbody>{done.map(({ c, customer }) => <tr key={c.id}><td className="small">{when(c.doneAt)}</td><td className="small">{customer}</td><td className="small">{callTopicLabel(c.topic)}</td><td className="small">{c.result ?? "—"}</td></tr>)}</tbody></table></div>
      </section>}
    </>
  );
}
