import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { hasFeature } from "@/server/features";
import { portalContext } from "@/server/portal/context";
import { SAME_DAY, listSameDay } from "@/server/same-day/service";
import { isReady, sameDaySettings } from "@/server/same-day/settings";
import { formatINR } from "@/lib/money";
import { ACTIVE, STATUS, type SameDayStatus } from "@/lib/same-day";

export const metadata = { title: "Same Day Delivery — Vishwaship" };
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" });

/** Same Day Delivery within the city (Porter): its own list, separate from Orders. */
export default async function SameDayList() {
  const ctx = await portalContext();
  if (!(await hasFeature(ctx.org.id, SAME_DAY))) notFound();
  const [list, cfg] = await Promise.all([listSameDay(ctx.org.id), sameDaySettings()]);
  const ready = isReady(cfg);
  return (
    <>
      <AutoRefresh active={list.some((o) => ACTIVE.includes(o.status as SameDayStatus))} everyMs={20_000} />
      <div className="page-h"><div><h1>Same Day Delivery</h1><p className="small muted" style={{ margin: "4px 0 0" }}>A Porter driver picks up now and delivers in the same city today. For other cities, use Orders.</p></div>
        {ready && <Link className="btn btn-orange" href="/portal/same-day/new/">New Same Day delivery</Link>}</div>
      {!ready && <p className="note" role="status"><b>Opening soon.</b> We are waiting for Porter to activate our account. Booking opens here as soon as it is done. Your normal orders are not affected.</p>}
      <section className="card p0">
        {list.length === 0 ? <div className="empty"><b>No Same Day deliveries yet</b><span className="small muted">Your deliveries and their live status will show here.</span></div> : (
          <ul className="plain-list">{list.map((o) => { const st = STATUS[o.status as SameDayStatus]; return (
            <li key={o.id}><Link href={`/portal/same-day/${o.id}/`} className="row wrap between" style={{ gap: 10, color: "inherit" }}>
              <span><b>{o.number}</b>{o.mode === "test" && <span className="chip c-draft" style={{ marginLeft: 6 }}>Test</span>}<span className="small muted" style={{ display: "block" }}>{o.city} · to {o.drop.name} · {when(o.createdAt)}</span></span>
              <span className="row" style={{ gap: 10 }}><span className={`chip ${st.chip}`}>{st.label}</span><b>{formatINR(o.status === "failed" ? 0 : o.fareFinal ? o.chargedPaise : o.sellPaise)}</b></span>
            </Link></li>
          ); })}</ul>
        )}
      </section>
    </>
  );
}
