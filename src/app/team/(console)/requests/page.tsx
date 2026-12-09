import { ChoiceButton } from "@/components/team/ChoiceButton";
import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { requireTeam } from "@/server/team/session";
import { requestHandleAction } from "@/server/team/work-actions";
import { allRequests, canHandleRequests, REQUEST_KINDS } from "@/server/team/work/selfservice";

const TONE: Record<string, string> = { open: "pending", in_progress: "on_hold", done: "approved", declined: "rejected" };
const LABEL: Record<string, string> = { open: "New", in_progress: "In progress", done: "Done", declined: "Declined" };

export default async function Requests({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; status?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("request", "view");
  const rows = await allRequests(ctx, sp.status);
  const handle = canHandleRequests(ctx) && !ctx.preview;
  if (!ctx.grants.some((g) => g.resource === "request" && g.action === "view" && g.scope === "company")) return <><Head title="Requests" /><Empty action={{ href: "/team/me/?tab=requests", label: "My requests" }}>Your own requests to HR are under My profile.</Empty></>;
  return (
    <>
      <Head title="Employee requests" sub="What team members have asked HR for.">
        <Link className="tm-btn alt auto" href="/team/requests/">Open</Link><Link className="tm-btn alt auto" href="/team/requests/?status=all">All</Link>
      </Head>
      <Flash sp={sp} />
      {rows.length ? rows.map((r) => (
        <section className="tm-card" key={r.id}>
          <div className="tm-head" style={{ marginBottom: 6 }}><h2>{r.subject}</h2><div className="tm-row"><Status value="ok" label={REQUEST_KINDS.find((k) => k.key === r.kind)?.label ?? r.kind} /><Status value={TONE[r.status]} label={LABEL[r.status]} /></div></div>
          <p className="tm-small tm-muted" style={{ margin: 0 }}>{r.name} · {dDateTime(r.createdAt)}{r.handlerName ? ` · handled by ${r.handlerName}` : ""}</p>
          {r.details ? <p style={{ whiteSpace: "pre-wrap" }}>{r.details}</p> : null}
          {r.response ? <p className="tm-small"><b>Reply:</b> {r.response}</p> : null}
          {handle && r.userId !== ctx.userId && ["open", "in_progress"].includes(r.status) ? (
            <form action={requestHandleAction}><input type="hidden" name="id" value={r.id} /><Back value="/team/requests/" />
              <Field label="Reply to the person" hint="Needed to close or decline."><input type="text" name="response" maxLength={1000} defaultValue={r.response ?? ""} /></Field>
              <div className="tm-row"><ChoiceButton className="tm-btn alt" name="status" value="in_progress">Working on it</ChoiceButton><ChoiceButton className="tm-btn" name="status" value="done">Done</ChoiceButton><ChoiceButton className="tm-btn danger" name="status" value="declined">Decline</ChoiceButton></div>
            </form>) : null}
        </section>)) : <Empty>No requests are waiting.</Empty>}
    </>
  );
}
