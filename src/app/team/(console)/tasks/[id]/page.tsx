import { ChoiceButton } from "@/components/team/ChoiceButton";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Back, Field, Flash, Head, Next, Status, dDateTime } from "@/components/team/ui";
import { Forbidden } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { taskAttachAction, taskCheckAction, taskCommentAction, taskFileAction, taskHandoverAction, taskStatusAction } from "@/server/team/work-actions";
import { members, WorkError } from "@/server/team/work/core";
import { getTask, OPEN_STATUSES } from "@/server/team/work/tasks";

const STATUS: Record<string, string> = { open: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done", cancelled: "Cancelled" };
const TONE: Record<string, string> = { open: "sent", in_progress: "sent", blocked: "on_hold", done: "approved", cancelled: "cancelled" };

export default async function TaskPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string }> }) {
  const [{ id }, sp] = [await params, await searchParams];
  const ctx = await requireTeam("task", "view");
  const d = await getTask(ctx, id).catch((e) => { if (e instanceof WorkError || e instanceof Forbidden) return null; throw e; });
  if (!d) notFound();
  const t = d.task, back = `/team/tasks/${t.id}/`;
  const open = OPEN_STATUSES.includes(t.status);
  const name = (u: string | null) => (u ? d.names.get(u) ?? "—" : "System");
  const left = d.checklist.filter((c) => !c.done).length;
  const all = open && d.canEdit ? await members() : [];
  const me = all.find((m) => m.userId === ctx.userId);
  // a manager can pick anyone in their team; the owner can pick a teammate or their own manager (the server checks again)
  const people = all.filter((m) => m.userId !== t.ownerUserId && (d.canManage || (!!m.departmentId && m.departmentId === me?.departmentId) || m.userId === me?.managerUserId));
  const next = !open ? { next: t.status === "done" ? "Nothing more: this task is done" : "Nothing more: this task was cancelled", owner: name(t.completedBy ?? t.createdBy) }
    : t.status === "blocked" ? { next: "The owner clears what is blocking it, or hands it over", owner: name(t.ownerUserId) }
    : left ? { next: `The owner finishes ${left} checklist step${left === 1 ? "" : "s"} and marks the task done`, owner: name(t.ownerUserId) }
    : { next: "The owner does the work and marks it done", owner: name(t.ownerUserId) };
  return (
    <>
      <p className="tm-small"><Link href="/team/tasks/">← All tasks</Link></p>
      <Head title={t.title} sub={`${t.number} · created by ${name(t.createdBy)} on ${dDateTime(t.createdAt)}`}>
        <Status value={TONE[t.status]} label={STATUS[t.status]} />{d.late ? <Status value="rejected" label="Overdue" /> : null}
      </Head>
      <Flash sp={sp} />
      <Next next={next.next} owner={next.owner} />
      <div className="tm-two">
        <section className="tm-card" aria-labelledby="h-d"><h2 id="h-d">Details</h2>
          <dl className="tm-dl"><dt>Owner</dt><dd>{t.ownerUserId ? name(t.ownerUserId) : "Nobody yet"}</dd><dt>Priority</dt><dd>{t.priority[0].toUpperCase() + t.priority.slice(1)}</dd><dt>Due</dt><dd>{dDateTime(t.dueAt)}</dd>
            {t.slaDueAt ? <><dt>Time limit</dt><dd>{dDateTime(t.slaDueAt)}</dd></> : null}
            {t.escalationCount ? <><dt>Escalated</dt><dd>{t.escalationCount} time(s), last {dDateTime(t.escalatedAt)}</dd></> : null}
            {t.completedAt ? <><dt>Done</dt><dd>{name(t.completedBy)} · {dDateTime(t.completedAt)}</dd></> : null}</dl>
          {t.description ? <p style={{ whiteSpace: "pre-wrap" }}>{t.description}</p> : null}
          {open && d.canEdit ? (
            <div className="tm-row">
              {t.status !== "in_progress" ? <form action={taskStatusAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="status" value="in_progress" /><Back value={back} /><button className="tm-btn alt" type="submit">{t.status === "blocked" ? "Unblock" : "Start"}</button></form> : null}
              <form action={taskStatusAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="status" value="done" /><Back value={back} /><button className="tm-btn" type="submit">Mark done</button></form>
            </div>) : null}
          {!open && d.canEdit && t.status === "done" ? <form action={taskStatusAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="status" value="in_progress" /><Back value={back} /><button className="tm-btn alt auto" type="submit">Reopen</button></form> : null}
        </section>
        <section className="tm-card" aria-labelledby="h-c"><h2 id="h-c">Checklist {d.checklist.length ? `(${d.checklist.length - left}/${d.checklist.length})` : ""}</h2>
          {d.checklist.length ? <ul className="tm-time">{d.checklist.map((c) => (
            <li key={c.id}>{open && d.canEdit
              ? <form action={taskCheckAction} className="tm-row"><input type="hidden" name="itemId" value={c.id} /><input type="hidden" name="done" value={c.done ? "0" : "1"} /><Back value={back} /><span style={{ flex: "1 1 180px", textDecoration: c.done ? "line-through" : undefined }}>{c.label}</span><button className={c.done ? "tm-btn sm alt" : "tm-btn sm"} type="submit" aria-label={`${c.done ? "Untick" : "Tick"}: ${c.label}`}>{c.done ? "Undo" : "Tick"}</button></form>
              : <span style={{ textDecoration: c.done ? "line-through" : undefined }}>{c.done ? "✓ " : "○ "}{c.label}</span>}</li>))}</ul> : <p className="tm-muted">No checklist on this task.</p>}
        </section>
      </div>
      <section className="tm-card" aria-labelledby="h-f"><h2 id="h-f">Files</h2>
        {d.attachments.length ? <ul className="tm-time">{d.attachments.map((a) => <li key={a.id}><form action={taskFileAction} className="tm-row"><input type="hidden" name="attachmentId" value={a.id} /><Back value={back} /><span style={{ flex: "1 1 180px" }}>{a.fileName} <span className="tm-small tm-muted">· {name(a.uploadedBy)} · {dDateTime(a.createdAt)}</span></span><button className="tm-btn sm alt" type="submit">Open</button></form></li>)}</ul> : <p className="tm-muted">No files attached.</p>}
        {open && d.canEdit ? <form action={taskAttachAction} className="tm-row"><input type="hidden" name="id" value={t.id} /><Back value={back} /><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" aria-label="File to attach (PDF, JPG or PNG up to 5 MB)" required style={{ flex: "1 1 200px" }} /><button className="tm-btn alt auto" type="submit">Attach</button></form> : null}
      </section>
      <section className="tm-card" aria-labelledby="h-n"><h2 id="h-n">Comments and history</h2>
        {d.comments.length ? <ul className="tm-time">{d.comments.map((c) => <li key={c.id}><div className="tm-small tm-muted">{name(c.authorUserId)} · {dDateTime(c.createdAt)} {c.kind === "handover" ? <Status value="on_hold" label="Handover" /> : null}</div><div style={{ whiteSpace: "pre-wrap" }}>{c.body}</div></li>)}</ul> : <p className="tm-muted">No comments yet.</p>}
        {!ctx.preview ? <form action={taskCommentAction}><input type="hidden" name="id" value={t.id} /><Back value={back} /><Field label="Add a comment"><textarea name="body" rows={2} maxLength={2000} required /></Field><button className="tm-btn alt auto" type="submit">Add comment</button></form> : null}
      </section>
      {open && d.canEdit ? (
        <details className="tm-more"><summary>Hand over, block or cancel</summary>
          {d.isOwner || d.canManage ? <form action={taskHandoverAction}><input type="hidden" name="id" value={t.id} /><Back value={back} />
            <Field label="Hand over to" hint={d.canManage ? undefined : "Someone in your own team, or your manager."}><select name="toUserId" required><option value="">Choose a person</option>{people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select></Field>
            <Field label="Handover note" hint="What is done, what is left, anything the next person must know. It stays on the task."><textarea name="note" rows={3} required maxLength={2000} /></Field>
            <button className="tm-btn alt auto" type="submit">Hand over</button></form> : null}
          <form action={taskStatusAction} style={{ marginTop: 12 }}><input type="hidden" name="id" value={t.id} /><Back value={back} />
            <Field label="Reason"><input type="text" name="note" required maxLength={300} /></Field>
            <div className="tm-row">{t.status !== "blocked" ? <ChoiceButton className="tm-btn alt" name="status" value="blocked">Mark blocked</ChoiceButton> : null}{d.canManage || t.createdBy === ctx.userId ? <ChoiceButton className="tm-btn danger" name="status" value="cancelled">Cancel task</ChoiceButton> : null}</div></form>
        </details>) : null}
    </>
  );
}
