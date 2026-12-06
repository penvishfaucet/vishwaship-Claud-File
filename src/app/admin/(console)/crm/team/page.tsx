import Link from "next/link";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { requireStaff } from "@/server/auth/session";
import { PRESENCE_LABEL, type Presence, fmtMinutes, istDay, teamDay } from "@/server/crm/presence";
import { istShort, telLink, waLink } from "@/lib/crm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team Live — CRM — Vishwaship Admin" };

const CHIP: Record<Presence, string> = { online: "c-active", on_call: "c-active", idle: "c-pending", offline: "c-failed" };
const time = (d: Date | null) => (d ? d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }) : "—");
const ago = (d: Date | null, now: Date) => {
  if (!d) return "aaj nahi aaye";
  const m = Math.round((now.getTime() - d.getTime()) / 60_000);
  return m < 1 ? "abhi" : m < 60 ? `${m} min pehle` : m < 24 * 60 ? `${Math.floor(m / 60)} ghante pehle` : istShort(d);
};
const PAGE: Array<[RegExp, string]> = [[/crm\/today/, "Aaj ka kaam"], [/crm\/lead_/, "ek lead khola hai"], [/crm\/team/, "Team Live"], [/crm\/?$/, "CRM Leads"], [/crm\/earnings/, "My Earnings"]];
const where = (p: string | null) => (p ? PAGE.find(([r]) => r.test(p))?.[1] ?? (p.replace(/^\/admin\//, "").replace(/\/$/, "") || "Dashboard") : "");

/**
 * Admin → Team Live (owner only): every salesman on one screen — online or not (call them in one tap if not), when they
 * started today, how long they actually worked, calls / WhatsApp / follow-ups, and every conversation with the note.
 */
export default async function TeamLive({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  await requireStaff("crm.manage");
  const sp = await searchParams;
  const now = new Date();
  const today = istDay(now);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.day ?? "") && sp.day! <= today ? sp.day! : today;
  const isToday = day === today;
  const team = await teamDay(day, now);
  const sum = (k: "calls" | "connected" | "interested" | "whatsapp" | "overdue" | "signedUp") => team.reduce((n, t) => n + t[k], 0);
  const onlineN = team.filter((t) => t.presence !== "offline").length;
  const prevDay = istDay(new Date(new Date(`${day}T12:00:00Z`).getTime() - 86400_000));
  const nextDay = istDay(new Date(new Date(`${day}T12:00:00Z`).getTime() + 86400_000));

  const tile = (k: string, v: number | string, sub?: string, bad?: boolean) => (
    <div className="card" style={{ padding: 12 }}><div className="tiny muted">{k}</div><div style={{ fontSize: 22, fontWeight: 700 }} className={bad ? "red" : undefined}>{v}</div>{sub && <div className="tiny muted">{sub}</div>}</div>
  );
  const stat = (k: string, v: number, bad?: boolean) => (
    <div style={{ minWidth: 86 }}><div style={{ fontSize: 20, fontWeight: 700 }} className={bad && v > 0 ? "red" : undefined}>{v}</div><div className="tiny muted">{k}</div></div>
  );

  return (
    <>
      {isToday && <AutoRefresh active everyMs={30_000} />}
      <p className="small"><Link className="link" href="/admin/crm/">← CRM Leads</Link></p>
      <div className="page-h">
        <div>
          <h1>Team Live</h1>
          <p className="small muted" style={{ margin: "4px 0 0", maxWidth: 760 }}>
            Aapke salesmen abhi online hain ya nahi, aaj kitna kaam kiya, aur kis lead se kya baat hui. Koi offline hai to 📞 dabakar seedha call kijiye.
            {isToday && " Page har 30 second me apne aap update hota hai."}
          </p>
        </div>
        <nav className="pills" aria-label="Day">
          <Link className="pill" href={`/admin/crm/team/?day=${prevDay}`}>← Pichhla din</Link>
          <span className="pill on">{isToday ? "Aaj" : new Date(`${day}T12:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</span>
          {!isToday && <Link className="pill" href={nextDay >= today ? "/admin/crm/team/" : `/admin/crm/team/?day=${nextDay}`}>Agla din →</Link>}
        </nav>
      </div>

      <div className="grid3 mb16" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))" }}>
        {isToday && tile("Abhi online", `${onlineN} / ${team.length}`, onlineN < team.length ? `${team.length - onlineN} offline` : "sab online ✅", onlineN < team.length)}
        {tile("Calls", sum("calls"), `${sum("connected")} se baat hui`)}
        {tile("Interested", sum("interested"))}
        {tile("WhatsApp bheje", sum("whatsapp"))}
        {tile("Signed up", sum("signedUp"))}
        {tile("Late follow-ups", sum("overdue"), "abhi pending", sum("overdue") > 0)}
      </div>

      {team.length === 0 && <div className="card empty"><p>Abhi koi salesman nahi hai. <Link className="link" href="/admin/staff/">Staff</Link> me jaakar role “Sales” ke saath jodiye.</p></div>}

      <ul className="col" style={{ gap: 12, padding: 0, margin: 0 }}>
        {team.map((t) => {
          const remind = `Namaste ${t.name.split(/\s+/)[0]} ji, aap abhi Vishwaship CRM pe online nahi dikh rahe. Kripya login karke "Aaj ka kaam" shuru kijiye. 🙏`;
          return (
            <li key={t.id} className="card" style={{ padding: 14, listStyle: "none" }}>
              <div className="row between wrap" style={{ gap: 10, alignItems: "flex-start" }}>
                <div style={{ minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
                    <b style={{ fontSize: 16 }}>{t.name}</b>
                    {isToday && <span className={`chip ${CHIP[t.presence]}`}>{PRESENCE_LABEL[t.presence]}</span>}
                    <span className="tiny muted">{t.role}</span>
                  </div>
                  <div className="tiny muted" style={{ marginTop: 4 }}>
                    Aaj aaye: <b>{time(t.firstSeenAt)}</b> · Kaam ka time: <b>{fmtMinutes(t.activeMinutes)}</b>
                    {isToday && <> · Last dikhe: <b className={t.presence === "offline" ? "red" : ""}>{ago(t.lastWorkAt ?? t.lastSeenAt, now)}</b></>}
                    {isToday && t.presence !== "offline" && t.lastPath && <> · abhi: {where(t.lastPath)}</>}
                  </div>
                </div>
                {t.mobile ? (
                  <div className="row wrap" style={{ gap: 6 }}>
                    <a className={`btn btn-sm ${t.presence === "offline" && isToday ? "btn-orange" : "btn-outline"}`} href={telLink(t.mobile)}>📞 Call {t.name.split(/\s+/)[0]}</a>
                    <a className="btn btn-sm crm-wa" href={waLink(t.mobile, remind)} target="_blank" rel="noopener noreferrer">💬 WhatsApp</a>
                  </div>
                ) : <span className="tiny muted">Mobile number nahi hai — <Link className="link" href="/admin/staff/">Staff</Link> me jodiye</span>}
              </div>

              <div className="row wrap" style={{ gap: 18, marginTop: 12 }}>
                {stat("Calls", t.calls)}
                {stat("Baat hui", t.connected)}
                {stat("Interested", t.interested)}
                {stat("WhatsApp", t.whatsapp)}
                {stat("Leads pe kaam", t.leadsTouched)}
                {stat("Signed up", t.signedUp)}
                {stat("Late follow-ups", t.overdue, true)}
                {stat("Naye, bina call", t.untouched, true)}
                {stat("Kul open leads", t.openLeads)}
              </div>

              <details className="mt12">
                <summary className="small b" style={{ cursor: "pointer" }}>Aaj kis se kya baat hui ({t.timeline.length})</summary>
                {t.timeline.length === 0 ? <p className="small muted">Is din koi call / WhatsApp / note nahi.</p> : (
                  <div className="tbl-wrap mt8"><table className="tbl">
                    <thead><tr><th>Time</th><th>Lead</th><th>Kya kiya</th><th>Baat / note</th></tr></thead>
                    <tbody>{t.timeline.map((a, i) => (
                      <tr key={i}>
                        <td className="small" style={{ whiteSpace: "nowrap" }}>{time(a.at)}</td>
                        <td className="small"><Link className="link" href={`/admin/crm/${a.leadId}/`}>{a.lead}</Link></td>
                        <td className="small" style={{ whiteSpace: "nowrap" }}>{a.what}</td>
                        <td className="small" style={{ whiteSpace: "pre-wrap" }}>{a.body || <span className="muted">—</span>}</td>
                      </tr>
                    ))}</tbody>
                  </table></div>
                )}
              </details>
            </li>
          );
        })}
      </ul>
      <p className="tiny muted mt12">
        🟢 Online = pichhle 3 minute me panel pe kaam kiya · 📞 Call pe = pichhle 15 minute me call log kiya · 🟡 = panel khula hai par 10 minute se koi click / typing nahi · 🔴 Offline = panel band.
        “Kaam ka time” sirf wahi minute ginta hai jab panel screen pe khula tha aur koi kaam ho raha tha.
      </p>
    </>
  );
}
