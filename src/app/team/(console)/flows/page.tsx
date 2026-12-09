import Link from "next/link";
import { and, gt, isNull, lte, or } from "drizzle-orm";
import { Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { getDb, schema } from "@/server/db/client";
import { approvalQueue } from "@/server/team/approvals";
import { can } from "@/server/team/authz";
import { FLOWS, listFlows, type FlowKey } from "@/server/team/dept/core";
import { requireTeam } from "@/server/team/session";
import { namesOf } from "@/server/team/work/core";

const ST: Record<string, string> = { open: "Waiting to be picked up", accepted: "Picked up", done: "Finished", failed: "Sent back", cancelled: "Cancelled" };
const tone = (s: string, late: boolean) => (late ? "failed" : s === "done" ? "completed" : s === "failed" ? "changes_requested" : s === "accepted" ? "approved" : s === "cancelled" ? "closed" : "pending");
const link = (f: { flow: string; recordId: string }) => (f.flow === "lead_handoff" ? `/team/sales/?lead=${f.recordId}` : f.flow === "payroll_inputs" ? "/team/finance/?tab=payroll" : "/team/approvals/");

export default async function Flows({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; show?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("flow", "view");
  const rows = await listFlows(ctx, { status: sp.show === "all" ? undefined : "open" });
  const names = await namesOf(rows.flatMap((r) => [r.ownerUserId, r.startedBy]).filter((u): u is string => !!u));
  const pending = can(ctx, "approval", "view") ? await approvalQueue(ctx, "pending") : [];
  const now = new Date();
  const db = await getDb();
  const dels = can(ctx, "permission", "view") ? await db.select().from(schema.delegations).where(and(lte(schema.delegations.startsAt, now), or(isNull(schema.delegations.endsAt), gt(schema.delegations.endsAt, now)))) : [];
  const delNames = await namesOf(dels.flatMap((d) => [d.fromUserId, d.toUserId]));
  return (
    <>
      <Head title="Handoffs between departments" sub="Work that passes from one department to another: who has it now, by when, and what happens if it is sent back." />
      <Flash sp={sp} />
      <section className="tm-card" aria-labelledby="h-open"><h2 id="h-open">{sp.show === "all" ? "All handoffs" : "Open handoffs"}</h2>
        <p className="tm-small"><Link href={sp.show === "all" ? "/team/flows/" : "/team/flows/?show=all"}>{sp.show === "all" ? "Show only open ones" : "Show finished ones too"}</Link></p>
        {rows.length ? <table className="tm-table"><thead><tr><th>Handoff</th><th>With</th><th>By when</th><th>Status</th></tr></thead><tbody>
          {rows.map((r) => <tr key={r.id}><td data-l="Handoff"><Link href={link(r)}><b>{r.title}</b></Link><div className="tm-small tm-muted">{FLOWS[r.flow as FlowKey]?.name ?? r.flow}{r.attempts > 1 ? ` · attempt ${r.attempts}` : ""}</div></td>
            <td data-l="With">{r.ownerUserId ? names.get(r.ownerUserId) ?? "—" : r.ownerRole === "super_admin" ? "Owner" : r.ownerRole === "finance_manager" ? "Finance Manager" : "—"}</td><td data-l="By when">{dDateTime(r.slaDueAt)}</td>
            <td data-l="Status"><Status value={tone(r.status, r.late)} label={r.late ? "Late" : ST[r.status] ?? r.status} />{r.status === "failed" && r.lastError ? <div className="tm-small">Reason: {r.lastError}</div> : null}{r.escalatedAt ? <div className="tm-small tm-muted">Manager told {dDateTime(r.escalatedAt)}</div> : null}</td></tr>)}
        </tbody></table> : <p className="tm-muted">Nothing is waiting between departments.</p>}
      </section>
      <section className="tm-card" aria-labelledby="h-ap"><h2 id="h-ap">Approvals and delegation</h2>
        <p>{pending.length ? <><b>{pending.length}</b> request(s) are waiting for your decision. <Link href="/team/approvals/">Open Approvals</Link></> : "Nothing is waiting for your decision."}</p>
        {dels.length ? <ul className="tm-time">{dels.map((d) => <li key={d.id}><b>{delNames.get(d.toUserId) ?? "—"}</b> decides for <b>{delNames.get(d.fromUserId) ?? "—"}</b>{d.endsAt ? ` until ${dDateTime(d.endsAt)}` : ""} <span className="tm-muted">({d.reason})</span></li>)}</ul> : null}
        {can(ctx, "permission", "edit") ? <p className="tm-small">When a manager is away, set a stand-in under <Link href="/team/admin/people/">People &amp; roles</Link>. Nobody can approve their own request, with or without a stand-in.</p> : <p className="tm-small tm-muted">When a manager is away, the Super Admin sets a stand-in who decides for them.</p>}
      </section>
      <section className="tm-card" aria-labelledby="h-how"><h2 id="h-how">How each handoff works</h2>
        {(Object.keys(FLOWS) as FlowKey[]).map((k) => { const f = FLOWS[k]; return (
          <details key={k}><summary><b>{f.name}</b></summary>
            <dl className="tm-dl"><dt>Starts when</dt><dd>{f.trigger}</dd><dt>Who has it</dt><dd>{f.owner}</dd><dt>Time limit</dt><dd>{f.sla}</dd><dt>What is passed on</dt><dd>{f.shared}</dd><dt>If it is wrong</dt><dd>{f.retry}</dd><dt>Record kept</dt><dd>Every step (started, picked up, sent back, finished, late) is written to the audit log.</dd></dl></details>); })}
      </section>
    </>
  );
}
