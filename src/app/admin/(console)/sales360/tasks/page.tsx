import Link from "next/link";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { nextWork } from "@/server/crm-app/lead";
import { bucketText, kpis, namesOf, workQueue } from "@/server/sales360/core";
import { initials, links, ordersText } from "@/server/sales360/view";
import { istShort } from "@/lib/crm";
import { qualityLabel, stageLabel } from "@/lib/sales360";

export const dynamic = "force-dynamic";

const WAITING = [["replies", "Customer replies"], ["overdue", "Overdue follow-ups"], ["callbacks", "Callbacks"], ["hot", "Hot leads"], ["fresh", "New leads"], ["promises", "Promises / plan"], ["onboarding", "Onboarding"]] as const;

/** Sales360 → My tasks: today's work queue in Next-Best-Action order (design p.7, mobile p.16). */
export default async function Tasks() {
  const a = await pageActor();
  const [queue, k, msgs, work] = await Promise.all([workQueue(a, 60), kpis(a), quickMessages(), nextWork(a)]);
  const startId = work.leadId ?? queue[0]?.id;
  const names = await namesOf(queue.map((q) => q.assignedTo));
  const intro = msgs.find((m) => m.key === "intro")?.text ?? "";
  const mineEmpty = queue.length > 0 && queue[0].assignedTo !== a.userId;
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Today&apos;s work queue</h2><p className="s3-sub">{k.callsToday} call(s) logged today · {queue.length} waiting</p></div>
        {startId && <Link className="s3-btn pri" href={`/admin/sales360/lead/${startId}/${work.leadId ? "?work=1" : ""}`}>▶ Start My Work</Link>}
      </div>
      {work.leadId && <p className="s3-chips" style={{ margin: "0 0 12px" }} aria-label="Work waiting">{WAITING.filter(([key]) => work.counts[key]).map(([key, label]) => <span key={key} className={`s3-pill ${key === "replies" || key === "overdue" ? "red" : "blue"}`}>{label} · {work.counts[key]}</span>)}</p>}
      {mineEmpty && <p className="s3-note">You have nothing due, so this shows unassigned leads. Assign them first from <Link className="link" href="/admin/sales360/leads/?stage=new&owner=none">Unassigned</Link>.</p>}
      <section className="s3-card">
        <h2>Priority tasks</h2>
        {!queue.length && <p className="s3-muted">All done — nothing due right now. 🎉</p>}
        <ul className="s3-q" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {queue.map((l) => {
            const lk = links(l, intro);
            return (
              <li key={l.id}>
                <span className="s3-av">{initials(l.name)}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Link href={`/admin/sales360/lead/${l.id}/`}><b>{l.name}</b>{l.company ? ` · ${l.company}` : ""}</Link>
                  <div className="s3-muted"><b style={l.bucket === 3 ? { color: "#c2410c" } : undefined}>{bucketText(l)}</b> · {qualityLabel(l.quality)} · {stageLabel(l.stage)} · {ordersText(l)}/mo{l.assignedTo !== a.userId ? ` · ${l.assignedTo ? names.get(l.assignedTo) : "Unassigned"}` : ""}</div>
                </div>
                <span className="s3-muted" style={{ whiteSpace: "nowrap", color: l.bucket <= 2 ? "#b91c1c" : undefined }}>{l.bucket === 3 && l.cadenceNextAt ? istShort(l.cadenceNextAt) : l.nextFollowUpAt ? istShort(l.nextFollowUpAt) : l.slaDueAt ? `due ${istShort(l.slaDueAt)}` : ""}{l.cadenceStartAt ? <div>Msg {Math.min(5, l.waSteps)}/5 · Call {Math.min(5, l.callAttempts)}/5</div> : null}</span>
                {lk.tel && <a className="s3-btn sm" href={lk.tel}>Call</a>}
                {l.cadenceNext?.startsWith("msg") && <Link className="s3-btn sm wa" href={`/admin/sales360/leads/?stage=${l.stage}&q=${encodeURIComponent(l.mobile ?? l.name)}`}>Message</Link>}
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
