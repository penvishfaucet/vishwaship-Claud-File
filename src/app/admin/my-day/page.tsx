import Link from "next/link";
import { BrandLogo } from "@/components/BrandLogo";
import { HrForm } from "@/components/admin/HrForm";
import { MonthDays, PaySummary } from "@/components/admin/MonthDays";
import { SelfiePunch } from "@/components/admin/SelfiePunch";
import { StaffHeartbeat } from "@/components/admin/StaffHeartbeat";
import { dayText } from "@/lib/staff-joining";
import { hm, isMonth, istDate, monthLabel, shiftMonth } from "@/lib/staff-pay";
import { staffLogout } from "@/server/auth/actions";
import { requireStaff } from "@/server/auth/session";
import { holidays, isSales, myDay, myLeaves, needsCheckIn, payMonth } from "@/server/staff-attendance";
import { cancelLeaveAction, leaveAction } from "@/server/staff-hr-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "My Day — Vishwaship", robots: { index: false, follow: false } };
const clock = (d: Date) => d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const hour = (hhmm: string) => clock(new Date(`2027-01-01T${hhmm}:00+05:30`));

/** The staff member's own day: selfie in, selfie out, leave, the month with every cut, payslips. */
export default async function MyDay({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const s = await requireStaff(), now = new Date(), today = istDate(now), sp = await searchParams;
  const month = sp.month && isMonth(sp.month) ? sp.month : today.slice(0, 7);
  const [d, must] = await Promise.all([s.role === "owner" ? null : myDay(s.userId, now), needsCheckIn(s, now)]);
  const on = !!d?.on && !s.impersonatorId;
  const [pay, leaves, hol] = await Promise.all([d?.person.attendanceFrom ? payMonth(s.userId, month, now) : null, on ? myLeaves(s.userId, now) : [], holidays(today.slice(0, 4))]);
  const row = d?.row ?? null, t = d?.person.terms, next = hol.filter((h) => h.day >= today).slice(0, 4);
  return (
    <div className="vs" style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <header className="hr-top"><BrandLogo height={42} onDark /><form action={staffLogout}><button className="btn btn-sm btn-outline">Log out</button></form></header>
      <main className="hr-main">
        <div className="row between wrap" style={{ gap: 10 }}><div><h1>{s.name}</h1><p className="small muted" style={{ margin: "2px 0 0" }}>{d ? `${d.person.code} · ${d.person.jobTitle} · ` : ""}{dayText(today)}</p></div>{!must && <Link className="btn btn-navy" href="/admin/">Open my work</Link>}</div>
        <section className="card hr-sec">
          {!d ? <p className="small" style={{ margin: 0 }}>{s.role === "owner" ? <>The owner has no attendance. See your team in <Link className="link" href="/admin/attendance/">Attendance</Link>.</> : "Your pay terms are not saved yet. Please ask the owner."}</p>
            : !on ? <p className="small" style={{ margin: 0 }}>{d.person.attendanceFrom ? `Your selfie attendance starts on ${dayText(d.person.attendanceFrom)}.` : <>Your selfie attendance starts after you sign your agreement. <Link className="link" href="/admin/joining/">Open the agreement</Link></>}</p>
            : row?.checkOutAt ? <><h2>Your day is complete</h2><p style={{ margin: 0 }}>In {clock(row.checkInAt!)}, out {clock(row.checkOutAt)}: {hm(Math.max(0, Math.round((+row.checkOutAt - +row.checkInAt!) / 60_000)))} at work.</p></>
            : row?.checkInAt ? <><h2>Working since {clock(row.checkInAt)}</h2><p className="small muted">Take a selfie when you leave. Your working time ends at {hour(t!.timeTo)}; leaving earlier {t!.lateCut ? "is cut from the salary" : "is recorded"}.</p><SelfiePunch side="out" /></>
            : row?.status === "leave" ? <><h2>You are on leave today</h2>{row.source === "self" && <><p className="small muted">If you came to work, cancel the leave first.</p><form action={cancelLeaveAction}><input type="hidden" name="day" value={today} /><button className="btn btn-outline">Cancel today’s leave</button></form></>}</>
            : <><h2>{d.off ? `Today is off: ${d.off}` : "Start your day with a selfie"}</h2><p className="small muted">{d.off ? "Working today? You can still record it." : <>Your working time is {hour(t!.timeFrom)} to {hour(t!.timeTo)}. {t!.lateCut ? `More than ${t!.graceMinutes} minutes late is cut from the salary.` : ""}</>}</p><SelfiePunch side="in" /></>}
        </section>
        {on && <section className="card hr-sec"><h2>Leave</h2>
          <p className="small muted" style={{ marginTop: 0 }}>{t!.freeLeaves} free {t!.freeLeaves === 1 ? "day" : "days"} in each month. Further days are cut from the salary.</p>
          <HrForm action={leaveAction}><div className="field"><label htmlFor="lv-day">Date</label><input id="lv-day" name="day" type="date" className="input" min={today} required /></div><div className="field" style={{ flexGrow: 2 }}><label htmlFor="lv-why">Reason</label><input id="lv-why" name="reason" className="input" maxLength={300} required /></div><button className="btn btn-navy">Tell about my leave</button></HrForm>
          {leaves.length > 0 && <ul className="hr-list" style={{ marginTop: 12 }}>{leaves.map((l) => <li key={l.day}><span><b>{dayText(l.day)}</b> {l.reason}</span><form action={cancelLeaveAction}><input type="hidden" name="day" value={l.day} /><button className="btn btn-sm btn-outline">Cancel</button></form></li>)}</ul>}
          {next.length > 0 && <p className="small muted" style={{ margin: "12px 0 0" }}>Next holidays: {next.map((h) => `${h.name} (${dayText(h.day)})`).join(", ")}</p>}
        </section>}
        {d?.person.attendanceFrom && <section className="card hr-sec">
          <div className="row between wrap" style={{ gap: 8, marginBottom: 10 }}><h2 style={{ margin: 0 }}>{monthLabel(month)}</h2><span className="row" style={{ gap: 6 }}><Link className="btn btn-sm btn-outline" href={`/admin/my-day/?month=${shiftMonth(month, -1)}`}>Previous</Link>{month < today.slice(0, 7) && <Link className="btn btn-sm btn-outline" href={`/admin/my-day/?month=${shiftMonth(month, 1)}`}>Next</Link>}</span></div>
          {!pay ? <p className="small muted" style={{ margin: 0 }}>Nothing recorded for this month.</p> : <>
            <PaySummary pay={pay.pay} adjust={pay.adjust} total={pay.totalPaise} commission={pay.commissionPaise} />
            <p className="small muted">{pay.status === "paid" ? <>Paid on {dayText(pay.paidOn!)} ({pay.paymentRef}). </> : pay.status === "closed" ? "Ready, not paid yet. " : pay.ended ? "Not closed yet; the owner checks it first. " : "If you come on time on all days that are left. "}{pay.status !== "open" && <a className="link" href={`/api/admin/payslip/?month=${month}`}>Download payslip</a>}</p>
            {isSales(s.role) && <p className="small"><Link className="link" href="/admin/crm/earnings/">My Earnings (commission)</Link></p>}
            <MonthDays pay={pay.pay} /></>}
        </section>}
      </main>
      {!s.impersonatorId && <StaffHeartbeat />}
    </div>
  );
}
