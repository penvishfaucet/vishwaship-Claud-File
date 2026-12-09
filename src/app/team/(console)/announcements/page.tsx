import { Back, Empty, Field, Flash, Head, dDateTime } from "@/components/team/ui";
import { can, listScope } from "@/server/team/authz";
import { listDepartments } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";
import { announcePublishAction, announceWithdrawAction } from "@/server/team/work-actions";
import { visibleAnnouncements } from "@/server/team/work/selfservice";

export default async function Announcements({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("announcement", "view");
  const rows = await visibleAnnouncements(ctx);
  const scope = listScope(ctx, "announcement", "create");
  const all = await listDepartments();
  const deps = all.filter((d) => scope.all || scope.departmentIds.includes(d.id));
  const depName = (id: string | null) => (id ? `${all.find((d) => d.id === id)?.name ?? "one"} team` : "everyone");
  return (
    <>
      <Head title="Announcements" sub="News from the company and from your team." />
      <Flash sp={sp} />
      {can(ctx, "announcement", "create") && !ctx.preview ? (
        <details className="tm-more"><summary>Post an announcement</summary>
          <form action={announcePublishAction}><Back value="/team/announcements/" />
            <Field label="Title"><input type="text" name="title" required maxLength={160} /></Field>
            <Field label="Message"><textarea name="body" rows={4} required maxLength={4000} /></Field>
            <div className="tm-row">
              <Field label="Who sees it"><select name="departmentId" required={!scope.all}>{scope.all ? <option value="">Everyone</option> : null}{deps.map((d) => <option key={d.id} value={d.id}>{d.name} team</option>)}</select></Field>
              <Field label="Show for (days)" hint="Leave empty to keep it until you take it down."><input type="number" name="days" min={1} max={90} /></Field>
            </div>
            <button className="tm-btn auto" type="submit">Post</button>
          </form>
        </details>) : null}
      {rows.length ? rows.map((n) => (
        <section className="tm-card" key={n.id}><h2>{n.title}</h2><p style={{ whiteSpace: "pre-wrap" }}>{n.body}</p>
          <div className="tm-row" style={{ justifyContent: "space-between" }}><span className="tm-small tm-muted">{n.by} · {dDateTime(n.publishedAt)} · for {depName(n.departmentId)}{n.expiresAt ? ` · until ${dDateTime(n.expiresAt)}` : ""}</span>
            {n.canWithdraw && !ctx.preview ? <form action={announceWithdrawAction}><input type="hidden" name="id" value={n.id} /><Back value="/team/announcements/" /><button className="tm-btn sm alt" type="submit">Take down</button></form> : null}</div>
        </section>)) : <Empty>No announcements right now.</Empty>}
    </>
  );
}
