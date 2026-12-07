import { formatINR } from "@/lib/money";
import { StatusChip } from "@/lib/status";
import type { SupportShipment } from "@/server/admin/awb-lookup";

const day = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Admin Support: one shipment at a glance — AWB, order, client, receiver, courier and the partner it was booked through. */
export function SupportShipmentCard({ x }: { x: SupportShipment }) {
  const pay = x.paymentType === "cod" ? `COD ${formatINR(x.codAmountPaise)}` : x.paymentType === "fod" ? "FOD (receiver pays freight)" : "Prepaid";
  return (
    <section className="card" style={{ padding: 14 }} aria-label={`Shipment ${x.awb ?? x.orderNumber}`}>
      <div className="row between wrap" style={{ gap: 8, marginBottom: 8 }}>
        <h3 style={{ fontSize: 15, margin: 0 }}>AWB <a className="id-link mono" href={`/admin/shipments/${x.shipmentId}/#tracking`}>{x.awb ?? "not assigned yet"}</a></h3>
        <StatusChip status={x.status} />
      </div>
      <dl className="kv-list" style={{ fontSize: 13 }}>
        <dt>Booked through</dt><dd><b style={{ color: "var(--orange-2)" }}>{x.partner}</b>{x.accountLabel && x.accountLabel !== x.partner ? <span className="muted"> · account “{x.accountLabel}”</span> : null}</dd>
        <dt>Courier ticket</dt><dd><a className="link" href={`/admin/shipments/${x.shipmentId}/#courier-ticket`}>Raise ticket with {x.partner} →</a></dd>
        <dt>Courier</dt><dd>{x.courier}{x.service && x.service !== x.courier ? ` · ${x.service}` : ""}</dd>
        <dt>Client</dt><dd><a className="link" href={`/admin/customers/${x.orgId}/`}>{x.clientName}</a></dd>
        <dt>Order ID</dt><dd><a className="id-link" href={`/admin/shipments/${x.shipmentId}/`}>{x.orderNumber}</a>{x.lrNumber ? <span className="muted"> · LR <span className="mono">{x.lrNumber}</span></span> : null}</dd>
        <dt>Receiver</dt><dd>{x.receiverName || "—"}{x.receiverMobile ? ` · ${x.receiverMobile}` : ""}</dd>
        <dt>Deliver to</dt><dd>{[x.receiverCity, x.receiverState, x.receiverPincode].filter(Boolean).join(", ") || "—"}</dd>
        <dt>Payment</dt><dd>{pay} · {x.mode}</dd>
        <dt>Weight · charge</dt><dd>{(x.weightGrams / 1000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} kg · {formatINR(x.sellPaise)}</dd>
        <dt>Booked</dt><dd>{day(x.bookedAt)}{x.deliveredAt ? ` · delivered ${day(x.deliveredAt)}` : x.lastLocation ? ` · last scan ${x.lastLocation}` : ""}</dd>
      </dl>
    </section>
  );
}
