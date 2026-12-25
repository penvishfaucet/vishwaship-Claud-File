import Link from "next/link";
import { HrForm } from "@/components/admin/HrForm";
import { MonthDays, PaySummary } from "@/components/admin/MonthDays";
import { dayText } from "@/lib/staff-joining";
import { isMonth, istDate, monthLabel, shiftMonth } from "@/lib/staff-pay";
import { requireStaff } from "@/server/auth/session";
import { payMonth } from "@/server/staff-attendance";
import { salaryAction } from "@/server/staff-hr-actions";
import { kycData, staffCard } from "@/server/staff-joining";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata = { title: "Salary — Vishwaship Admin" };

/** One person's month: every day, the cuts, bonus / advance, close, paid. */
export default async function SalaryOf({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ month?: string }> }) {
  await requireStaff("staff.manage");
  const { id } = await params, sp = await searchParams, today = istDate(new Date()), month = sp.month && isMonth(sp.month) ? sp.month : today.slice(0, 7);
  const [m, card] = await Promise.all([payMonth(id, month), staffCard(id)]);
  if (!card) notFound();
  const bank = kycData(card.kyc), hidden = <><input type="hidden" name="userId" value={id} /><input type="hidden" name="month" value={month} /></>;
  return (
    <div className="col" style={{ gap: 16 }}>
      <p className="small" style={{ margin: 0 }}><Link className="link" href={`/admin/salary/?month=${month}`}>← Salary</Link></p>
      <div className="row between wrap" style={{ gap: 10 }}><h1 style={{ margin: 0 }}>{card.user.name}: {monthLabel(month)}</h1><span className="row" style={{ gap: 6 }}><Link className="btn btn-sm btn-outline" href={`/admin/salary/${id}/?month=${shiftMonth(month, -1)}`}>Previous</Link>{month < today.slice(0, 7) && <Link className="btn btn-sm btn-outline" href={`/admin/salary/${id}/?month=${shiftMonth(month, 1)}`}>Next</Link>}</span></div>
      {!m ? <p className="card hr-sec small">No salary for this month.</p> : <>
        <section className="card hr-sec"><PaySummary pay={m.pay} adjust={m.adjust} total={m.totalPaise} commission={m.commissionPaise} />
          {m.status === "open" && <div className="col" style={{ gap: 14, marginTop: 14 }}>
            <HrForm action={salaryAction}>{hidden}<input type="hidden" name="op" value="adjust" /><div className="field"><label htmlFor="sl-r">Bonus (+) or advance (−), ₹</label><input id="sl-r" name="rupees" className="input" defaultValue={m.adjust.paise ? String(m.adjust.paise / 100) : ""} placeholder="500 or -500" /></div><div className="field" style={{ flexGrow: 2 }}><label htmlFor="sl-n">What for (printed on the payslip)</label><input id="sl-n" name="note" className="input" maxLength={160} defaultValue={m.adjust.note} /></div><button className="btn btn-outline">Save</button></HrForm>
            {m.pay.noExit > 0 && <p className="err small" style={{ margin: 0 }}>{m.pay.noExit} day(s) have no exit time. Correct them below first.</p>}
            {m.ended ? <HrForm action={salaryAction}>{hidden}<input type="hidden" name="op" value="close" /><button className="btn btn-orange" disabled={m.pay.noExit > 0}>Everything is right: close the month</button></HrForm> : <p className="small muted" style={{ margin: 0 }}>You can close the month after its last day.</p>}
          </div>}
          {m.status === "closed" && <div className="col" style={{ gap: 14, marginTop: 14 }}>
            <p className="small" style={{ margin: 0 }}>{bank ? <>Pay to: <b>{bank.accountName}</b>, {bank.account}, {bank.ifsc}{bank.upi ? `, UPI ${bank.upi}` : ""}</> : "No bank details: the KYC form is not filled."}</p>
            <HrForm action={salaryAction}>{hidden}<input type="hidden" name="op" value="paid" /><div className="field"><label htmlFor="sl-d">Paid on</label><input id="sl-d" name="paidOn" type="date" className="input" required max={today} defaultValue={today} /></div><div className="field"><label htmlFor="sl-u">UTR / reference (or Cash)</label><input id="sl-u" name="ref" className="input" required maxLength={80} /></div><button className="btn btn-orange">I have paid it</button></HrForm>
            <HrForm action={salaryAction}>{hidden}<input type="hidden" name="op" value="reopen" /><button className="btn btn-sm btn-outline">Open the month again</button></HrForm>
          </div>}
          {m.status === "paid" && <p className="small" style={{ marginBottom: 0 }}>Paid on {dayText(m.paidOn!)} ({m.paymentRef}). Added to Business Expenses as Staff salary.</p>}
          {m.status !== "open" && <p style={{ margin: "12px 0 0" }}><a className="btn btn-sm btn-outline" href={`/api/admin/payslip/?month=${month}&user=${id}`}>Download payslip (PDF)</a></p>}
        </section>
        <section className="card hr-sec"><h2>Day by day</h2><MonthDays pay={m.pay} fix={m.status === "open" ? (day) => `/admin/attendance/?day=${day}&person=${id}` : undefined} /></section>
      </>}
    </div>
  );
}
