import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq } from "drizzle-orm";
import { formatINR } from "@/lib/money";
import { statusLabel } from "@/lib/status";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { pnlShipments } from "@/server/finance/pnl";
import { LabelDownload } from "@/components/labels/LabelDownload";
import { labelFormatsFor } from "@/server/labels/formats";
import { PodCard } from "@/components/tracking/ShipmentTracking";
import { PodRetry } from "@/components/tracking/PodRetry";
import { podView } from "@/server/tracking/pod";
import { OrderSummary } from "@/components/orders/OrderSummary";
import { orderSummary } from "@/server/orders/summary";
import { partnerName } from "@/server/admin/awb-lookup";
import { listCourierTickets, partnerMailSettings } from "@/server/support/courier-tickets";
import { PartnerBadge, RaiseCourierTicket } from "@/components/admin/CourierTickets";
import { courierIssueLabel } from "@/lib/courier-tickets";

export default async function AdminShipment({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await requireStaff("shipments.read");
  const db = await getDb();
  const [row] = await db.select({ s: schema.shipments, o: schema.orders, org: schema.orgs }).from(schema.shipments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId)).where(eq(schema.shipments.id, id));
  if (!row) notFound();
  const { s: x, o, org } = row;
  const events = await db.select().from(schema.shipmentEvents).where(eq(schema.shipmentEvents.shipmentId, id)).orderBy(desc(schema.shipmentEvents.occurredAt));
  const pkgs = await db.select().from(schema.packages).where(eq(schema.packages.orderId, o.id));
  const [q] = await db.select().from(schema.quotes).where(eq(schema.quotes.id, x.quoteId));
  const secureFee = Number((q?.priced as { secure?: { feePrePaise?: number } } | undefined)?.secure?.feePrePaise ?? 0);
  const priced = q?.priced as {
    markup?: { bps: number; source: string; ruleVersion: number }; costPreTax?: number; sellingSubtotal?: number; gst?: number; total?: number; pending?: string;
    providerComponents?: Array<{ code: string; label: string; amount: number }>; providerTaxInclusive?: boolean; providerQuoteRef?: string; chargeableWeightGrams?: number;
    lines?: Array<{ code: string; label: string; costPreTax: number; sellPreTax: number; markupEligible: boolean }>; payer?: { sender: number; receiver: number };
  } | undefined;
  const qreq = q?.request as { originPincode?: string; destinationPincode?: string; paymentType?: string; packages?: Array<{ count: number; lengthMm: number; breadthMm: number; heightMm: number; actualWeightGrams: number }> } | undefined;
  const showCost = can(s.role, "shipments.cost.read");
  // live charged vs actual courier cost (weight discrepancy, RTO, courier bill), the same figures as the P&L
  // the courier partner's own bill, live (saves the actual charge first, so the profit below uses it)
  const cb = showCost ? await (await import("@/server/admin/courier-bill")).courierBillFor(x) : null;
  const pl = showCost ? (await pnlShipments(null, x.orgId, 1, x.id)).rows[0] ?? null : null;
  const [cu] = await db.select({ email: schema.users.email }).from(schema.users).where(and(eq(schema.users.orgId, org.id), eq(schema.users.kind, "customer"))).orderBy(asc(schema.users.createdAt)).limit(1);
  const clientEmail = cu?.email ?? null;
  const pod = await podView(id, null);
  const [podRow] = await db.select().from(schema.shipmentPods).where(eq(schema.shipmentPods.shipmentId, id));
  const summary = await orderSummary(o.id, { customerSafe: false });
  const partner = partnerName(x.provider, o.mode);
  const [cTickets, cMail] = await Promise.all([listCourierTickets({ status: "all", shipmentId: x.id, limit: 20 }), partnerMailSettings()]);
  return (
    <>
      {summary && <div className="mb16"><OrderSummary s={summary}
        back={<Link className="btn btn-sm btn-soft" href={`/admin/customers/${org.id}/`}>← {org.businessName}</Link>}
        actions={<>{x.provider === "demo" && <span className="demo-badge">DEMO</span>}<a className="btn btn-sm btn-outline" href="#tracking">Event history</a></>}
        trackHref="#tracking" /></div>}
      {x.status !== "cancelled" && (
        <section className="card mb12" style={{ padding: 14 }} aria-label="Label">
          <h2 className="b small" style={{ marginTop: 0 }}>Label</h2>
          {x.awb ? <LabelDownload ids={[x.id]} api="/api/admin/labels" formats={labelFormatsFor(x.provider)} /> : <p className="small muted" style={{ margin: 0 }}>Label pending — the courier has not assigned the AWB / LRN yet.</p>}
        </section>
      )}
      <div className="split-2-1" style={{ alignItems: "start" }}>
        <section className="card" style={{ padding: 16 }}>
          <h2 className="b small" style={{ marginTop: 0 }}>Operations</h2>
          <dl className="kv-list">
            <dt>Booked via</dt><dd><PartnerBadge partner={partner} courier={x.carrierName} /> <span className="tiny muted">({x.provider} · {x.providerAccountId})</span></dd><dt>Actual carrier</dt><dd>{x.carrierName} · {x.serviceName}</dd>
            <dt>Provider ref</dt><dd className="mono">{x.providerOrderRef ?? "—"}</dd><dt>LR / pieces</dt><dd className="mono">{x.lrNumber ?? "—"}{x.pieceIds ? ` · ${(x.pieceIds as string[]).length} pieces` : ""}</dd>
            <dt>Booking / pickup / label</dt><dd>{x.bookingStatus} / {x.pickupStatus} / {x.labelStatus}</dd>
            <dt>Boxes</dt><dd>{pkgs.reduce((t, p) => t + p.count, 0)}</dd><dt>Chargeable / carrier wt</dt><dd>{(x.chargeableWeightGrams / 1000).toFixed(2)} kg / {x.carrierWeightGrams ? `${(x.carrierWeightGrams / 1000).toFixed(2)} kg` : "—"}</dd>
          </dl>
        </section>
        <section className="card" style={{ padding: 16 }}>
          <h2 className="b small" style={{ marginTop: 0 }}>Finance</h2>
          <dl className="kv-list">
            <dt>Customer total (incl. GST)</dt><dd>{formatINR(q?.totalPaise ?? x.sellPaise)}</dd>
            {o.paymentType === "fod" && <><dt>Charged to sender wallet</dt><dd>{formatINR(x.sellPaise)}</dd><dt>FOD from receiver</dt><dd>{formatINR(x.receiverFreightPaise ?? 0)}</dd></>}
            {showCost ? <>
              <dt>Carrier cost (pre-tax)</dt><dd>{formatINR(x.costPaise)}</dd>
              <dt>Markup applied</dt><dd>{priced?.markup ? `${priced.markup.bps / 100}% (${priced.markup.source}, v${priced.markup.ruleVersion})` : "—"}</dd>
              {secureFee > 0 && <><dt>Vishwaship Secure fee (pre-tax)</dt><dd>{formatINR(secureFee)} <a className="tiny link" href="/admin/secure-fund/">→ Secure Fund</a></dd></>}
              <dt>Margin (pre-tax){secureFee > 0 ? ", without Secure fee" : ""}</dt><dd>{priced?.sellingSubtotal !== undefined ? formatINR(priced.sellingSubtotal - secureFee - x.costPaise) : "—"}</dd>
            </> : <><dt>Cost &amp; margin</dt><dd className="muted">Restricted</dd></>}
            <dt>Vishwaship Client Email</dt><dd>{clientEmail ?? "—"}</dd>
            <dt>Recipient Email (Optional)</dt><dd>{(o.consignee as { email?: string }).email || "—"}</dd>
            <dt>Payment</dt><dd>{o.paymentType === "cod" ? `COD ${formatINR(o.codAmountPaise)}` : o.paymentType === "fod" ? "FOD (freight on delivery)" : "Prepaid"}</dd>
            {showCost && pl && <>
              <dt>Actual courier cost now (incl. GST)</dt><dd className={pl.coWeight + pl.coRto + pl.coOther > 0 ? "t-bad" : undefined}>{formatINR(pl.coCourier + pl.coWeight + pl.coRto + pl.coOther)}<div className="tiny muted">courier {formatINR(pl.coCourier)}{pl.coWeight ? ` + weight discrepancy ${formatINR(pl.coWeight)}` : ""}{pl.coRto ? ` + RTO ${formatINR(pl.coRto)}` : ""}{pl.coOther ? ` + other ${formatINR(pl.coOther)}` : ""}{pl.billed ? " · from courier bill" : ""}</div></dd>
              <dt>Charged to client (incl. GST)</dt><dd>{formatINR(pl.charged)}<div className="tiny muted">freight {formatINR(pl.chFreight)}{pl.chWeight ? ` + weight discrepancy ${formatINR(pl.chWeight)}` : ""}{pl.chRto ? ` + RTO ${formatINR(pl.chRto)}` : ""}{pl.chOther ? ` + other ${formatINR(pl.chOther)}` : ""}{pl.chMessages + pl.chAiCalls ? ` + messages/AI ${formatINR(pl.chMessages + pl.chAiCalls)}` : ""}</div></dd>
              <dt>Profit on this shipment</dt><dd className={pl.profit < 0 ? "t-bad b" : "b"}>{pl.profit < 0 ? "−" : ""}{formatINR(Math.abs(pl.profit))}<div className="tiny muted">after GST payable {formatINR(pl.gstNet)}</div></dd>
            </>}
            {showCost && x.carrierChargePaise != null && <><dt>Carrier-confirmed charge</dt><dd className={x.chargeCheck === "higher" ? "t-bad" : undefined}>{formatINR(x.carrierChargePaise)}{x.chargeCheck === "higher" ? " — above quote" : ""}</dd></>}
          </dl>
        </section>
      </div>
      {showCost && cb && (
        <section className="card mt16" style={{ padding: 16, borderColor: "#0ea5e9" }} aria-labelledby="cb-h">
          <h2 id="cb-h" className="b small" style={{ marginTop: 0 }}>Courier partner&apos;s actual bill (live from {partner ?? x.provider})</h2>
          {"error" in cb ? <p className="small t-bad">Could not read the bill: {cb.error}</p> : (() => {
            const b = cb.bill, quoted = x.costPaise, diff = b.preTaxPaise != null ? b.preTaxPaise - quoted : null;
            const secure = !!secureFee;
            if (!b.lines.length) return <p className="small muted" style={{ margin: 0 }}>The courier partner&apos;s API does not return the charges for this order. Check the order in the courier partner&apos;s panel (Billing → Shipping Charges); the courier cost here stays as quoted ({formatINR(quoted)} before GST) until a courier bill is imported.</p>;
            return <>
              <table className="tbl small"><tbody>
                {b.lines.map((l) => <tr key={l.key}><td>{l.label}{/rov/i.test(l.key) ? <span className="tiny b" style={{ marginLeft: 6, color: /owner/i.test(l.key) && secure ? "#b91c1c" : "#166534" }}>{/owner/i.test(l.key) ? "ROV Owner" : "ROV Carrier"}</span> : null}</td><td style={{ textAlign: "right" }}>{formatINR(l.paise)}</td></tr>)}
                <tr><td className="b">Before GST (actual)</td><td className="b" style={{ textAlign: "right" }}>{b.preTaxPaise != null ? formatINR(b.preTaxPaise) : "—"}</td></tr>
                <tr><td>Quoted courier cost before GST (at booking)</td><td style={{ textAlign: "right" }}>{formatINR(quoted)}</td></tr>
                {diff != null && <tr><td className="b">Difference (actual − quoted)</td><td className={diff > 0 ? "b t-bad" : "b"} style={{ textAlign: "right", color: diff < 0 ? "#166534" : undefined }}>{diff === 0 ? "₹0.00 — matches" : `${diff > 0 ? "+" : "−"}${formatINR(Math.abs(diff))} (${diff > 0 ? "+" : "−"}${formatINR(Math.round(Math.abs(diff) * 1.18))} incl. GST)`}</td></tr>}
              </tbody></table>
              {secure && b.rov === "owner" && <p className="small" style={{ color: "#b91c1c", margin: "8px 0 0" }}><b>Booked at ROV Owner, but the customer paid for Vishwaship Secure (carrier&apos;s risk).</b> The quote included the courier&apos;s ROV Carrier charge, so the actual bill is lower by that difference. The courier does not cover this shipment at carrier&apos;s risk.</p>}
              {secure && b.rov === "carrier" && <p className="small" style={{ color: "#166534", margin: "8px 0 0" }}>✓ Booked at ROV Carrier (carrier&apos;s risk), as the customer chose.</p>}
              <p className="tiny muted" style={{ margin: "6px 0 0" }}>The quote&apos;s &quot;Overhead charges&quot; is one figure from the courier partner&apos;s rate API (ROV + fuel + AWB + others); this bill shows them one by one.{cb.savedNow ? " The actual charge was saved just now; cost and profit on this page use it." : ""}</p>
            </>;
          })()}
        </section>
      )}
      {showCost && q && (
        <section className="card mt16" style={{ padding: 16 }} aria-labelledby="qb-h">
          <h2 id="qb-h" className="b small" style={{ marginTop: 0 }}>Quote used for this booking — exactly as the courier returned it</h2>
          <p className="small muted" style={{ margin: "0 0 8px" }}>
            {q.id} · {q.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} · source {priced?.providerQuoteRef ?? "—"} · {qreq?.originPincode} → {qreq?.destinationPincode} · {qreq?.paymentType?.toUpperCase()} ·
            {" "}chargeable {priced?.chargeableWeightGrams ? `${(priced.chargeableWeightGrams / 1000).toFixed(1)} kg` : "—"}
            {qreq?.packages?.length ? ` · ${qreq.packages.map((k) => `${k.count}× ${k.lengthMm / 10}×${k.breadthMm / 10}×${k.heightMm / 10} cm ${k.actualWeightGrams / 1000} kg`).join(", ")}` : ""}
            {priced?.providerTaxInclusive ? " · courier amounts include GST" : " · courier amounts before GST"}
          </p>
          {priced?.pending && <p className="small t-bad">Pending: {priced.pending}</p>}
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Charge</th><th>Courier amount</th><th>Margin applied</th><th>Customer amount (pre-tax)</th></tr></thead>
            <tbody>
              {(priced?.lines ?? []).map((l, i) => <tr key={i}><td className="small">{l.label} <span className="tiny muted">({l.code})</span></td><td>{formatINR(l.costPreTax)}</td><td className="small">{l.markupEligible ? "yes" : "no"}</td><td>{formatINR(l.sellPreTax)}</td></tr>)}
              <tr><td className="b small">Subtotal</td><td className="b">{formatINR(priced?.costPreTax ?? 0)}</td><td className="small">{priced?.markup ? `${priced.markup.bps / 100}%` : ""}</td><td className="b">{formatINR(priced?.sellingSubtotal ?? 0)}</td></tr>
              <tr><td className="small">GST</td><td /><td /><td>{formatINR(priced?.gst ?? 0)}</td></tr>
              <tr><td className="b small">Customer total</td><td /><td /><td className="b">{formatINR(priced?.total ?? q.totalPaise)}</td></tr>
            </tbody></table></div>
          {priced?.providerComponents && <p className="tiny muted" style={{ marginTop: 8 }}>Raw courier components: {priced.providerComponents.map((c) => `${c.label} ${formatINR(c.amount)}`).join(" · ")}</p>}
        </section>
      )}
      {x.provider !== "demo" && (
        <section className="card mt16" id="courier-ticket" style={{ padding: 16, scrollMarginTop: 80 }} aria-label="Courier ticket">
          <div className="row between wrap" style={{ gap: 8, marginBottom: 10 }}>
            <h2 className="b small" style={{ margin: 0 }}>Courier ticket</h2>
            <PartnerBadge partner={partner} courier={x.carrierName} />
          </div>
          {cTickets.length > 0 && (
            <ul className="col small" style={{ gap: 4, margin: "0 0 12px", padding: 0, listStyle: "none" }}>
              {cTickets.map((t) => <li key={t.id}>
                <a className="mono b link" href={`/admin/courier-tickets/?tab=all&q=${t.number}`}>{t.number}</a> · {courierIssueLabel(t.issue)} · {t.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })}
                {" · "}{t.status === "open" ? <b className="t-warn">Open</b> : <span className="t-ok">Closed</span>}{t.partnerRef ? <> · partner #<span className="mono">{t.partnerRef}</span></> : null}
                {(t.sends as unknown[]).length === 0 && <span className="t-bad"> · not sent</span>}
              </li>)}
            </ul>
          )}
          {can(s.role, "tickets.write")
            ? <RaiseCourierTicket shipmentId={x.id} partner={partner} awb={x.awb ?? x.lrNumber} mailReady={!!cMail[x.provider]?.to.length} />
            : <p className="tiny muted" style={{ margin: 0 }}>Only support staff can raise courier tickets.</p>}
        </section>
      )}
      {pod && pod.state !== "not_delivered" && (
        <section className="card mt16" style={{ padding: 16 }} aria-label="Proof of Delivery">
          <PodCard pod={{ ...pod, href: `/api/admin/shipments/${id}/pod` }} awb={x.awb} />
          <div className="row wrap mt8" style={{ gap: 10, alignItems: "center" }}>
            {can(s.role, "shipments.write") && pod.state !== "unsupported" && <PodRetry shipmentId={id} />}
            {podRow && <span className="tiny muted">Tries {podRow.attempts}{podRow.nextAttemptAt ? ` · next ${podRow.nextAttemptAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}{podRow.lastError ? ` · last: ${podRow.lastError}` : ""}</span>}
          </div>
        </section>
      )}
      <section className="card mt16" id="tracking" style={{ padding: 16, scrollMarginTop: 80 }}>
        <h2 className="b small" style={{ marginTop: 0 }}>Event history</h2>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Time (IST)</th><th>Status</th><th>Raw</th><th>Location</th><th>Source</th></tr></thead>
          <tbody>{events.map((e) => <tr key={e.id}><td className="small">{e.occurredAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td><td>{statusLabel(e.status)}</td><td className="mono tiny">{e.rawStatus}</td><td className="small">{e.location}</td><td className="small">{e.source}</td></tr>)}</tbody></table></div>
      </section>
    </>
  );
}
