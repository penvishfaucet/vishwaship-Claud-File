import { hm, type MonthPay } from "@/lib/staff-pay";

const time = (d: Date | null) => (d ? d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }) : "");
export const rupees = (p: number) => `${p < 0 ? "−" : ""}₹${(Math.abs(p) / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const TONE: Record<string, string> = { absent: "bad", leave: "warn", half: "warn", off: "off", holiday: "off", future: "off", not_employed: "off", waiting: "warn" };

/** The numbers of a salary month: what is earned, what is cut and why. */
export function PaySummary({ pay, adjust, total, commission }: { pay: MonthPay; adjust: { paise: number; note: string }; total: number; commission: number }) {
  return (
    <dl className="hr-pay">
      <div><dt>Salary{pay.employedDays < pay.daysInMonth ? ` for ${pay.employedDays} days` : ""}</dt><dd>{rupees(pay.salaryPaise)}</dd></div>
      <div><dt>Absent {pay.leaveUsed} {pay.leaveUsed === 1 ? "day" : "days"}: {pay.leaveFree} free, {pay.leaveCut} cut</dt><dd>{rupees(-pay.leaveCutPaise)}</dd></div>
      <div><dt>Late {hm(pay.lateMin)}, left early {hm(pay.earlyMin)}</dt><dd>{rupees(-pay.lateCutPaise)}</dd></div>
      {adjust.paise !== 0 && <div><dt>{adjust.note}</dt><dd>{rupees(adjust.paise)}</dd></div>}
      <div className="sum"><dt>To pay</dt><dd>{rupees(total)}</dd></div>
      {commission > 0 && <div><dt>Sales commission earned (paid separately in My Earnings)</dt><dd>{rupees(commission)}</dd></div>}
    </dl>
  );
}

/** Every day of the month with times and cuts. `fix`: link to correct a day (owner / manager). */
export function MonthDays({ pay, fix }: { pay: MonthPay; fix?: (day: string) => string }) {
  return (
    <div className="tbl-wrap"><table className="tbl hr-days"><thead><tr><th>Day</th><th>Status</th><th>In</th><th>Out</th><th>Late</th><th>Early</th><th>Cut</th>{fix && <th><span className="sr-only">Correct</span></th>}</tr></thead>
      <tbody>{pay.days.filter((d) => d.kind !== "future" && d.kind !== "not_employed").map((d) => (
        <tr key={d.day}><td>{new Date(`${d.day}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })}</td><td className={`hr-${d.noExit ? "bad" : TONE[d.kind] ?? "ok"}`}>{d.label}</td><td>{time(d.in)}</td><td>{time(d.out)}</td><td>{d.lateMin ? hm(d.lateMin) : ""}</td><td>{d.earlyMin ? hm(d.earlyMin) : ""}</td><td>{d.cutPaise ? rupees(d.cutPaise) : ""}</td>{fix && <td><a className="link small" href={fix(d.day)}>Correct</a></td>}</tr>
      ))}</tbody></table></div>
  );
}
