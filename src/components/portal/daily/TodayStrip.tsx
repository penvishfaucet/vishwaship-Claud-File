import "@/styles/client-daily.css";
import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { ClientToday } from "@/server/portal/daily";

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const day = (s: string) => new Date(`${s}T00:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });

/** Today's numbers for a client, each with one tap to the place where the work is done. */
export function TodayStrip({ t }: { t: ClientToday }) {
  const ndrWarn = t.ndr.open > 0;
  return (
    <section aria-labelledby="cd-today-h">
      <div className="cd-h"><h2 id="cd-today-h">Today</h2><Link className="small link" href="/portal/settings/daily-work/">Daily work settings</Link></div>
      <div className="cd-today">
        <Link className="cd-tile" href="/portal/orders/?bucket=new"><span className="cd-n">{t.toShip}</span><span className="cd-l">To ship</span><span className="cd-a">{t.toShip ? "Assign courier and print labels →" : "Create an order →"}</span></Link>
        <Link className="cd-tile" href="/portal/orders/?bucket=in_transit"><span className="cd-n">{t.inTransit}</span><span className="cd-l">In transit</span><span className="cd-a">Track →</span></Link>
        <Link className="cd-tile" href="/portal/orders/?bucket=delivered"><span className="cd-n">{t.deliveredToday}</span><span className="cd-l">Delivered today</span><span className="cd-a">See delivered →</span></Link>
        <Link className={`cd-tile${ndrWarn ? " warn" : ""}`} href="/portal/ndr/"><span className="cd-n">{t.ndr.open}</span><span className="cd-l">Failed delivery, needs your choice</span><span className="cd-a">{t.ndr.overdue ? `${t.ndr.overdue} past the time limit →` : t.ndr.nextDeadline ? `Act by ${when(t.ndr.nextDeadline)} →` : ndrWarn ? "Choose what to do →" : "Nothing waiting"}</span></Link>
        <Link className="cd-tile" href="/portal/billing/cod-remittance/"><span className="cd-n">{formatINR(t.cod.duePaise)}</span><span className="cd-l">COD due to you</span><span className="cd-a">{t.cod.nextPayOn ? `Next payout ${day(t.cod.nextPayOn)} →` : "See statements →"}</span></Link>
        <Link className={`cd-tile${t.wallet.low ? " warn" : ""}`} href="/portal/billing/?recharge=1"><span className="cd-n">{formatINR(t.wallet.availablePaise)}</span><span className="cd-l">Wallet balance</span><span className="cd-a">{t.wallet.low ? `Below your alert level of ${formatINR(t.wallet.thresholdPaise)}. Recharge →` : "Recharge →"}</span></Link>
      </div>
    </section>
  );
}
