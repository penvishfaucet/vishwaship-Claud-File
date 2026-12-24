import Link from "next/link";
import { and, desc, eq, inArray } from "drizzle-orm";
import { EventButtons, ScheduleForm } from "@/components/sales360/S360Phase4";
import { getDb, schema } from "@/server/db/client";
import { pageActor } from "@/server/sales360/actor";
import { isMgr, salesPeople } from "@/server/sales360/core";
import { week } from "@/server/sales360/calendar";
import { EVENT_KINDS, istDate } from "@/lib/sales360-quote";
import { OPEN_STAGES } from "@/lib/sales360";
import { SHOWN } from "@/server/crm/shown";

export const dynamic = "force-dynamic";

const KIND: Record<string, { label: string; tone: string }> = { call: { label: "Call", tone: "blue" }, meeting: { label: "Meeting", tone: "green" }, demo: { label: "Demo", tone: "orange" }, visit: { label: "Visit", tone: "orange" }, followup: { label: "Follow-up", tone: "grey" } };
const time = (d: Date) => d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
const dayHead = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });

/** Sales360 → Calendar (design p.9): the week's calls, meetings and follow-ups. */
export default async function Calendar({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const a = await pageActor();
  const sp = await searchParams;
  const mgr = isMgr(a);
  const w = await week(a, sp.w, sp.who);
  const people = mgr ? await salesPeople() : [];
  const db = await getDb();
  const L = schema.crmLeads;
  const leads = a.s360 === "finance" ? [] : await db.select({ id: L.id, name: L.name, company: L.company }).from(L)
    .where(and(SHOWN, inArray(L.stage, OPEN_STAGES), ...(mgr ? [] : [eq(L.assignedTo, a.userId)]))).orderBy(desc(L.lastActivityAt)).limit(200);
  const days = Array.from({ length: 7 }, (_, i) => new Date(w.start.getTime() + i * 86400_000));
  const today = istDate(new Date());
  const q = (p: Record<string, string | undefined>) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ w: sp.w, who: sp.who, ...p })) if (v) u.set(k, v); return `/admin/sales360/calendar/?${u}`; };
  const late = w.items.filter((i) => i.late && i.status === "planned").length;
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Sales calendar</h2><p className="s3-sub">{dayHead(days[0])} – {dayHead(days[6])} · {w.items.length} item(s){late ? ` · ${late} overdue` : ""}</p></div>
        <div className="row wrap" style={{ gap: 6 }}>
          <Link className="s3-btn" href={q({ w: istDate(new Date(w.start.getTime() - 7 * 86400_000 + 6 * 3600_000)) })}>‹ Previous</Link>
          <Link className="s3-btn" href={q({ w: undefined })}>This week</Link>
          <Link className="s3-btn" href={q({ w: istDate(new Date(w.start.getTime() + 7 * 86400_000 + 6 * 3600_000)) })}>Next ›</Link>
        </div>
      </div>
      {mgr && (
        <nav className="s3-chips" aria-label="Whose calendar" style={{ marginBottom: 10 }}>
          <Link className={`s3-chip ${!sp.who || sp.who === "all" ? "on" : ""}`} href={q({ who: undefined })}>Whole team</Link>
          {people.map((p) => <Link key={p.id} className={`s3-chip ${sp.who === p.id ? "on" : ""}`} href={q({ who: p.id })}>{p.name}</Link>)}
        </nav>
      )}
      <div className="s3-week">
        {days.map((d) => {
          const key = istDate(new Date(d.getTime() + 6 * 3600_000));
          const items = w.items.filter((i) => istDate(i.at) === key);
          return (
            <section key={key} className={`s3-day ${key === today ? "today" : ""}`} aria-label={dayHead(new Date(d.getTime() + 6 * 3600_000))}>
              <h3>{dayHead(new Date(d.getTime() + 6 * 3600_000))}</h3>
              {items.map((i) => (
                <div key={i.id} className={`s3-ev ${i.late && i.status === "planned" ? "late" : ""} ${i.status === "done" ? "done" : ""}`}>
                  <div className="row" style={{ justifyContent: "space-between", gap: 4 }}><b>{time(i.at)}</b><span className={`s3-pill ${KIND[i.kind]?.tone ?? "grey"}`}>{KIND[i.kind]?.label ?? i.kind}</span></div>
                  <div>{i.leadId ? <Link className="link" href={`/admin/sales360/lead/${i.leadId}/`}>{i.title}</Link> : i.title}</div>
                  {mgr && <div className="s3-muted">{i.who}</div>}
                  {i.kind !== "followup" && i.status === "planned" && (i.userId === a.userId || mgr) && <EventButtons id={i.id} />}
                  {i.status === "done" && <div className="s3-muted">✓ done</div>}
                </div>
              ))}
              {!items.length && <p className="s3-muted" style={{ margin: 0 }}>—</p>}
            </section>
          );
        })}
      </div>
      {a.s360 !== "finance" && (
        <section className="s3-card" aria-label="Schedule">
          <h2>+ Schedule</h2>
          <ScheduleForm kinds={EVENT_KINDS.map((k) => ({ key: k.key, label: k.label }))} me={a.userId}
            leads={leads.map((l) => ({ key: l.id, label: l.company ? `${l.company} (${l.name})` : l.name }))}
            people={mgr ? people.map((p) => ({ key: p.id, label: p.id === a.userId ? `${p.name} (me)` : p.name })) : undefined} />
          <p className="s3-muted">You get an email 30 minutes before each planned item. Follow-ups are set from the lead workspace (call outcome or “Follow-up”).</p>
        </section>
      )}
    </>
  );
}
