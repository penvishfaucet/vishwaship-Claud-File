import "@/styles/client-daily.css";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { portalContext } from "@/server/portal/context";
import { dismissChecklist, type ClientChecklist } from "@/server/portal/daily";

/** Guided first steps for a new client. Disappears when all four are done or the client hides it. */
export function FirstRunChecklist({ c }: { c: ClientChecklist }) {
  async function hide() {
    "use server";
    const ctx = await portalContext();
    await dismissChecklist(ctx.org.id);
    revalidatePath("/portal");
  }
  const next = c.steps.find((s) => !s.done);
  return (
    <section className="cd-check" aria-labelledby="cd-check-h">
      <div className="cd-h">
        <h2 id="cd-check-h">Get started: {c.doneCount} of {c.steps.length} done</h2>
        <form action={hide}><button className="btn btn-sm btn-outline" title="You can still do every step from the menu">Hide</button></form>
      </div>
      <div className="cd-bar" role="progressbar" aria-valuemin={0} aria-valuemax={c.steps.length} aria-valuenow={c.doneCount} aria-label="Setup progress"><i style={{ width: `${(c.doneCount / c.steps.length) * 100}%` }} /></div>
      {c.handoff && (c.handoff.salesName || c.handoff.note) ? <p className="small muted" style={{ margin: "10px 0 0" }}>{c.handoff.salesName ? <>Your Vishwaship contact: <b>{c.handoff.salesName}</b>. </> : null}{c.handoff.note ? <>Note from our team: {c.handoff.note}</> : null}</p> : null}
      <ol>
        {c.steps.map((s) => (
          <li key={s.key} className={s.done ? "done" : ""}>
            <span className="cd-dot" aria-hidden>{s.done ? "✓" : ""}</span>
            <span className="cd-t"><b>{s.label}{s.done ? <span className="sr-only"> (done)</span> : null}</b><span>{s.note ?? s.help}</span></span>
            {!s.done ? <Link className={`btn btn-sm ${next?.key === s.key ? "btn-orange" : "btn-outline"}`} href={s.href}>{s.action}</Link> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
