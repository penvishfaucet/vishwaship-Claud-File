import Link from "next/link";
import { notFound } from "next/navigation";
import { Phone } from "lucide-react";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { CancelSameDay } from "@/components/portal/sameday/CancelSameDay";
import { hasFeature } from "@/server/features";
import { portalContext } from "@/server/portal/context";
import { SAME_DAY, getSameDay } from "@/server/same-day/service";
import { formatINR } from "@/lib/money";
import { ACTIVE, CANCELLABLE, STATUS, type SameDayStatus, type Stop } from "@/lib/same-day";
import "@/styles/same-day.css";

export const metadata = { title: "Same Day delivery — Vishwaship" };
const when = (d: Date | null) => d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : null;

const Place = ({ title, s }: { title: string; s: Stop }) => (
  <div><span className="small muted">{title}</span><b style={{ display: "block" }}>{s.name} · {s.mobile}</b><span className="small">{[s.line1, s.line2, s.landmark, s.pincode].filter(Boolean).join(", ")}</span></div>
);

export default async function SameDayDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await portalContext();
  const o = (await hasFeature(ctx.org.id, SAME_DAY)) ? await getSameDay(ctx.org.id, (await params).id) : null;
  if (!o) notFound();
  const status = o.status as SameDayStatus, st = STATUS[status];
  const steps = [["Booked", o.porterOrderId ? o.createdAt : null], ["Driver found", o.acceptedAt], ["Picked up", o.startedAt], ["Delivered", o.endedAt]] as const;
  const refundWait = status === "cancelled" && !o.fareFinal;
  return (
    <>
      <AutoRefresh active={ACTIVE.includes(status) || refundWait} everyMs={15_000} />
      <div className="page-h"><div><h1>{o.number}</h1><p className="small muted" style={{ margin: "4px 0 0" }}>{o.city} · {o.vehicleLabel} · {when(o.createdAt)}</p></div><span className={`chip ${st.chip}`}>{st.label}</span></div>
      {o.mode === "test" && <p className="note small"><b>Test booking.</b> No real driver and no charge.</p>}
      <section className="card col" style={{ padding: 16, gap: 14 }}>
        <p style={{ margin: 0 }} role="status">{status === "failed" ? o.error ?? st.help : refundWait ? "Cancelled. Your refund comes to your wallet in a few minutes." : st.help}</p>
        {!["failed", "cancelled", "checking", "creating"].includes(status) && <ol className="sd-steps">{steps.map(([l, at]) => <li key={l} className={at ? "done" : undefined}><b className="small">{l}</b><span className="tiny muted">{when(at) ?? "Waiting"}</span></li>)}</ol>}
        {o.driver?.name && ["accepted", "live", "ended"].includes(status) && <div className="row wrap between" style={{ gap: 10 }}><span><span className="small muted">Driver</span><b style={{ display: "block" }}>{o.driver.name}</b><span className="small">{o.driver.vehicleNumber}</span></span>
          {o.driver.mobile && status !== "ended" && <a className="btn btn-sm btn-navy" href={`tel:+91${o.driver.mobile.slice(-10)}`}><Phone size={15} aria-hidden /> Call driver</a>}</div>}
        {o.trackingUrl && ["open", "accepted", "live"].includes(status) && <a className="btn btn-orange" style={{ alignSelf: "flex-start" }} href={o.trackingUrl} target="_blank" rel="noreferrer">Track live on the map</a>}
      </section>
      <section className="card col mt16" style={{ padding: 16, gap: 12 }}>
        <Place title="Pickup" s={o.pickup} /><Place title="Delivery" s={o.drop} />
        <div><span className="small muted">Parcel</span><b style={{ display: "block" }}>{o.goods}</b>{o.note && <span className="small">{o.note}</span>}</div>
        {status !== "failed" && <div><span className="small muted">{o.fareFinal ? "Final charge (incl. GST)" : status === "checking" ? "On hold in your wallet" : "Charged (incl. GST)"}</span><b style={{ display: "block" }}>{formatINR(o.fareFinal ? o.chargedPaise : o.sellPaise)}</b>{!o.fareFinal && ACTIVE.includes(status) && <span className="tiny muted">The final fare is known after delivery. Any difference goes to or from your wallet.</span>}</div>}
        {CANCELLABLE.includes(status) && <CancelSameDay id={o.id} />}
      </section>
      <p className="small"><Link className="link-navy" href="/portal/same-day/">All Same Day deliveries</Link></p>
    </>
  );
}
