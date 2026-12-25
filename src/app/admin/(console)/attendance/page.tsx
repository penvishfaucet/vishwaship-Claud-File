import Link from "next/link";
import { HrForm } from "@/components/admin/HrForm";
import { dayText } from "@/lib/staff-joining";
import { hm, istDate } from "@/lib/staff-pay";
import { requireStaff } from "@/server/auth/session";
import { FIXES, holidays, type LiveRow, liveDay } from "@/server/staff-attendance";
import { fixDayAction, holidayAction } from "@/server/staff-hr-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Attendance — Vishwaship Admin" };
const clock = (d: Date | null) => (d ? d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }) : "");
const hhmm = (d: Date | null) => (d ? new Date(+d + 330 * 60_000).toISOString().slice(11, 16) : "");
const CHIP: Record<LiveRow["state"], string> = { working: "c-active", left: "c-normal", late_missing: "c-cancelled", absent: "c-cancelled", not_yet: "c-in_transit", leave: "c-in_transit", off: "c-normal", not_started: "c-normal" };
const ONLINE: Record<string, string> = { online: "Online now", on_call: "On a call", idle: "Idle", offline: "Offline" };
const VIA: Record<string, string> = { none: "No selfie", camera_app: "Phone camera" };

/** Who is working right now, with the selfies; corrections and the holiday list. No salary on this page. */
export default async function Attendance({ searchParams }: { searchParams: Promise<{ day?: string; person?: string }> }) {
  const me = await requireStaff("staff.attendance"), now = new Date(), today = istDate(now), sp = await searchParams;
  const day = /^20\d{2}-\d{2}-\d{2}$/.test(sp.day ?? "") && !isNaN(+new Date(sp.day!)) && sp.day! <= today ? sp.day! : today;
  const year = today.slice(0, 4), [rows, thisYear, nextYear] = await Promise.all([liveDay(day, now), holidays(year), holidays(String(Number(year) + 1))]);
  const n = (f: (r: LiveRow) => boolean) => rows.filter(f).length;
  const back = istDate(new Date(+new Date(`${day}T12:00:00+05:30`) - 86_400_000)), fwd = istDate(new Date(+new Date(`${day}T12:00:00+05:30`) + 86_400_000));
  const hol = [...thisYear, ...nextYear].filter((h) => h.day >= today);
  return (
    <>
      <div className="page-h"><h1>Attendance{day === today ? " (live)" : ""}</h1></div>
      <div className="row wrap mb12" style={{ gap: 8, alignItems: "center" }}><Link className="btn btn-sm btn-outline" href={`/admin/attendance/?day=${back}`}>Previous day</Link><b>{dayText(day)}</b>{day < today && <><Link className="btn btn-sm btn-outline" href={`/admin/attendance/?day=${fwd}`}>Next day</Link><Link className="btn btn-sm btn-outline" href="/admin/attendance/">Today</Link></>}</div>
      <ul className="hr-counts"><li><b>{n((r) => r.state === "working")}</b>working</li><li><b>{n((r) => r.lateMin > 0)}</b>came late</li><li><b>{n((r) => ["late_missing", "not_yet", "absent"].includes(r.state))}</b>not in / absent</li><li><b>{n((r) => r.state === "leave")}</b>on leave</li><li><b>{n((r) => !!r.row?.checkOutAt)}</b>left</li></ul>
      {!rows.length ? <p className="card hr-sec small">No staff with pay terms yet. Add them in Staff &amp; Roles; attendance starts when they sign the agreement.</p> : (
        <ul className="hr-live">{rows.map((r) => (
          <li key={r.person.userId}>
            <div className="who"><div><b>{r.person.name}</b><span className="small muted">{r.person.jobTitle} · {r.person.code}</span></div><span className={`chip ${CHIP[r.state]}`}>{r.label}</span></div>
            {r.row?.checkInAt && <p>In <b>{clock(r.row.checkInAt)}</b>{r.row.checkOutAt ? <>, out <b>{clock(r.row.checkOutAt)}</b></> : ""}{r.workedMin ? ` · ${hm(r.workedMin)} at work` : ""}</p>}
            {(r.lateMin > 0 || r.earlyMin > 0) && <p className="hr-bad">{[r.lateMin ? `${hm(r.lateMin)} late` : "", r.earlyMin ? `left ${hm(r.earlyMin)} early` : ""].filter(Boolean).join(", ")}</p>}
            {day === today && <p className="muted">{ONLINE[r.presence] ?? "Offline"}{r.presence === "offline" && r.lastSeenAt ? `, last seen ${clock(r.lastSeenAt)}` : ""}</p>}
            {r.note && <p className="muted">{r.note}</p>}
            {(r.row?.inVia || r.row?.outVia) && <div className="hr-shots">{(["in", "out"] as const).map((side) => {
              const key = side === "in" ? r.row!.inPhoto : r.row!.outPhoto, via = side === "in" ? r.row!.inVia : r.row!.outVia, url = `/api/admin/attendance/?id=${r.row!.id}&side=${side}`;
              // eslint-disable-next-line @next/next/no-img-element
              return key ? <a key={side} href={url} target="_blank" rel="noreferrer"><img src={url} alt={`${r.person.name}, ${side === "in" ? "coming" : "leaving"}`} loading="lazy" />{side === "in" ? "In" : "Out"}{via && VIA[via] ? ` (${VIA[via]})` : ""}</a> : via === "none" ? <span key={side} className="small hr-bad">{side === "in" ? "In" : "Out"}: no selfie</span> : null;
            })}</div>}
            {(r.person.userId !== me.userId || me.role === "owner") && r.state !== "not_started" && <details open={sp.person === r.person.userId || undefined}><summary className="link small" style={{ cursor: "pointer" }}>Correct this day</summary>
              <HrForm action={fixDayAction}>
                <input type="hidden" name="userId" value={r.person.userId} /><input type="hidden" name="day" value={day} />
                <div className="field" style={{ flexBasis: "100%" }}><label htmlFor={`fx-${r.person.userId}`}>Change</label><select id={`fx-${r.person.userId}`} name="fix" className="select" defaultValue="times">{Object.entries(FIXES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                <div className="field"><label htmlFor={`ff-${r.person.userId}`}>Came in (for times)</label><input id={`ff-${r.person.userId}`} name="from" type="time" className="input" defaultValue={hhmm(r.row?.checkInAt ?? null)} /></div>
                <div className="field"><label htmlFor={`ft-${r.person.userId}`}>Left</label><input id={`ft-${r.person.userId}`} name="to" type="time" className="input" defaultValue={hhmm(r.row?.checkOutAt ?? null)} /></div>
                <div className="field" style={{ flexBasis: "100%" }}><label htmlFor={`fn-${r.person.userId}`}>Why</label><input id={`fn-${r.person.userId}`} name="note" className="input" maxLength={300} required /></div>
                <button className="btn btn-sm btn-navy">Save</button>
              </HrForm></details>}
          </li>
        ))}</ul>
      )}
      <section className="card hr-sec mt16"><h2>Paid holidays</h2>
        <p className="small muted" style={{ marginTop: 0 }}>The weekly off is paid by itself. Add the other holidays here (Holi, Diwali, Eid …) before the month is closed.</p>
        <HrForm action={holidayAction}><div className="field"><label htmlFor="hd-day">Date</label><input id="hd-day" name="day" type="date" className="input" required /></div><div className="field"><label htmlFor="hd-name">Name</label><input id="hd-name" name="name" className="input" maxLength={60} required /></div><button className="btn btn-navy">Add holiday</button></HrForm>
        {hol.length > 0 && <ul className="hr-list" style={{ marginTop: 14 }}>{hol.map((h) => <li key={h.day}><span><b>{dayText(h.day)}</b> {h.name}</span><HrForm action={holidayAction}><input type="hidden" name="day" value={h.day} /><button className="btn btn-sm btn-outline" name="remove" value="1">Remove</button></HrForm></li>)}</ul>}
      </section>
    </>
  );
}
