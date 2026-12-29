import { CopyBtn } from "@/components/portal/orders/ui";
import { AwbLink, OrderIdLink, portalOrderHref, portalTrackHref } from "@/components/IdLinks";
import Link from "next/link";
import { CheckCircle2, Hourglass, Scale, Wallet } from "lucide-react";
import { desc, eq, inArray } from "drizzle-orm";
import { dueText } from "@/server/weight/service";
import { noPhotos, photoTotal } from "@/lib/parcel-photos";
import { photoCounts } from "@/server/weight/parcel-photos";
import { DisputeForm } from "@/components/portal/DisputeForm";
import { formatINR } from "@/lib/money";
import { getDb, schema } from "@/server/db/client";
import { portalContext } from "@/server/portal/context";

const kg = (g: number) => `${(g / 1000).toFixed(2)} kg`;
const STATUS: Record<string, [string, string]> = { open: ["Being checked", "c-pending"], disputed: ["Under review", "c-pending"], accepted: ["Accepted", "c-draft"], waived: ["Waived — no charge", "c-active"], charged: ["Debited", "c-failed"] };

type Ev = { label: string; url?: string; urls?: string[]; note?: string; by?: string; claimedGrams?: number };
type Calc = { before?: { total: number }; after?: { total: number }; fod?: boolean; receiverBeforePaise?: number; receiverAfterPaise?: number } | null;

export default async function WeightDiscrepancyPage({ searchParams }: { searchParams: Promise<{ status?: string; id?: string; q?: string }> }) {
  const sp = await searchParams;
  const ctx = await portalContext();
  const db = await getDb();
  const all = await db.select({ w: schema.weightDisputes, s: schema.shipments, o: schema.orders }).from(schema.weightDisputes)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.weightDisputes.shipmentId)).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(eq(schema.weightDisputes.orgId, ctx.org.id)).orderBy(desc(schema.weightDisputes.createdAt)).limit(500);
  const pk = all.length ? await db.select().from(schema.packages).where(inArray(schema.packages.orderId, all.map((r) => r.o.id))) : [];
  const photos = await photoCounts(all.map((r) => r.s.id));
  const now = new Date();

  // Everything each row / card shows, worked out once.
  // ?id= comes from the red "Weight discrepancy" mark on an order in Orders: show just that one, dispute form already open
  const one = sp.id ? all.find((r) => r.w.id === sp.id) : undefined;
  const q = (sp.q ?? "").trim().toLowerCase();
  const hit = (r: (typeof all)[number]) => !q || r.o.orderNumber.toLowerCase().includes(q) || (r.s.awb ?? "").toLowerCase().includes(q);
  const items = all.filter((r) => (one ? r === one : (!sp.status || r.w.status === sp.status) && hit(r))).map(({ w, s, o }) => {
    const boxes = pk.filter((p) => p.orderId === o.id);
    const actual = boxes.reduce((t, b) => t + b.actualWeightGrams * b.count, 0);
    const vol = boxes.reduce((t, b) => t + Math.ceil((b.lengthMm * b.breadthMm * b.heightMm) / 1000 / 5000 * 1000) * b.count, 0);
    const ev = w.evidence as Ev[];
    const c = w.calc as Calc;
    const fodInfo = !!c?.fod && w.chargePaise === 0;
    const [label, chip] = fodInfo && w.status === "open" ? ["FoD — receiver pays", "c-pending"] : fodInfo && w.status === "accepted" ? ["FoD — closed", "c-draft"] : STATUS[w.status] ?? [w.status, "c-draft"];
    const open = (w.status === "open" || w.status === "charged") && w.deadlineAt > now;
    const debited = !!w.chargedAt && w.status !== "waived";
    const due = open ? (debited ? `Debited from your wallet. Courier weight wrong? Dispute by ${dueText(w.deadlineAt)} — refunded if the courier accepts.`
      : fodInfo ? `Courier weight wrong? Dispute by ${dueText(w.deadlineAt)}.`
      : `Vishwaship is checking the courier's weight; nothing is debited yet. You can raise a dispute by ${dueText(w.deadlineAt)}.`)
      : w.status === "open" ? "Time to dispute is over" : w.status === "disputed" ? (debited ? "Sent to the courier. The amount is refunded to your wallet if the courier accepts." : "Nothing is debited while the dispute is reviewed.") : null;
    const charge = fodInfo ? "No charge" : formatINR(w.chargePaise);
    const chargeNote = c?.fod ? `FoD: receiver pays ${formatINR(c.receiverBeforePaise ?? 0)} → ${formatINR(c.receiverAfterPaise ?? 0)} at delivery — nothing from your wallet` : c?.before && c.after ? `booked ${formatINR(c.before.total)} → courier weight ${formatINR(c.after.total)} incl. GST` : null;
    const evidence = ev.length ? ev.map((e, i) => (
      <div key={i}>{e.url ? <a className="link" href={e.url} target="_blank" rel="noreferrer">{e.label}</a> : e.label}{e.by === "seller" && e.claimedGrams ? ` (you: ${kg(e.claimedGrams)})` : ""}{e.urls?.map((u, j) => <a key={j} className="link" href={u} target="_blank" rel="noreferrer" style={{ marginLeft: 4 }}>[{j + 1}]</a>)}</div>
    )) : "—";
    const form = (m: string) => (open ? <DisputeForm id={w.id} idSuffix={m} startOpen={false} savedPhotos={photoTotal(photos.get(s.id) ?? noPhotos())} declaredKg={Number(((actual || w.declaredGrams) / 1000).toFixed(2))} /> : null);
    const nBoxes = boxes.reduce((t, b) => t + b.count, 0);
    const dims = nBoxes === 1 ? `(${boxes[0].lengthMm / 10} × ${boxes[0].breadthMm / 10} × ${boxes[0].heightMm / 10}) cm` : nBoxes > 1 ? `${nBoxes} boxes` : null;
    const excess = Math.max(0, w.revisedChargeableGrams - s.chargeableWeightGrams);
    return { w, s, o, c, dims, excess, fodInfo, actual, vol, label, chip, due, charge, chargeNote, evidence, form };
  });

  const cnt = (st: string) => all.filter((r) => r.w.status === st).length;
  const debitedSum = all.filter((r) => r.w.chargedAt && r.w.status !== "waived").reduce((t, r) => t + r.w.chargePaise, 0);
  const tile = (icon: React.ReactNode, cls: string, label: string, value: string, sub?: string) => (
    <div className="cr-tile"><span className={`cr-ic ${cls}`}>{icon}</span><div><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div></div>
  );
  const dt = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <>
      <div className="page-h"><div><h1>Weight Discrepancies</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Take action on weight discrepancies, track your disputes and see the history.</p></div></div>
      <div className="cr-tiles mb12" aria-label="Summary">
        {tile(<Scale size={18} />, "i-blue", "Total Weight Discrepancies", String(all.length))}
        {tile(<Wallet size={18} />, "i-orange", "Debited from wallet", formatINR(debitedSum), `${cnt("charged")} debited`)}
        {tile(<Hourglass size={18} />, "i-purple", "Disputes under review", String(cnt("disputed")), "waiting for the courier")}
        {tile(<CheckCircle2 size={18} />, "i-green", "Refunded / waived", String(cnt("waived")), "courier accepted, no charge")}
      </div>
      <details className="card mb12 bill-recharge"><summary>How weight discrepancy works</summary><div style={{ padding: "0 14px 14px" }}>
        <p className="small muted" style={{ margin: 0 }}>When the courier’s measured weight is higher than what you booked, it appears here, in your wallet passbook (with the AWB) and by email. Extra charge = your same rate for the courier’s weight minus what you paid at booking, plus GST. The courier takes this amount at once, so it is debited from your wallet at once (the balance can go below zero). If the courier weight is wrong, press Raise dispute and add photos before the date and time shown on the line (up to 7 days; some couriers give only about a day). We send it to the courier, and if the courier accepts it the full amount comes back to your wallet. FoD (freight on delivery): nothing is charged to you — the receiver pays the updated freight at delivery; you are only informed.</p>
      </div></details>
      {one && (
        <div className={`note mb12 ${(one.w.status === "open" || one.w.status === "charged") && one.w.deadlineAt > now ? "wd-focus" : ""}`} role="status">
          <b>Order {one.o.orderNumber}{one.s.awb ? ` · AWB ${one.s.awb}` : ""}</b> — {(one.w.status === "open" || one.w.status === "charged") && one.w.deadlineAt > now
            ? <>you booked <b>{kg(one.w.declaredGrams)}</b>; the courier weighed this parcel at <b>{kg(one.w.carrierGrams)}</b>{one.w.chargedAt ? <>, so <b>{formatINR(one.w.chargePaise)}</b> (incl. GST) was debited from your wallet</> : one.w.chargePaise > 0 ? <>. Extra charge: <b>{formatINR(one.w.chargePaise)}</b> (incl. GST), not debited yet</> : null}. If the courier weight is wrong, raise a dispute below with your weight and photos before <b>{dueText(one.w.deadlineAt)}</b>.</>
            : <>details of this weight discrepancy are below.</>}{" "}
          <Link className="link" href="/portal/tools/weight-discrepancy/">Show all</Link>
        </div>
      )}
      <div className="bill-sub">
        <nav className="pills wd-pills" aria-label="Status" style={{ margin: 0 }}>
          <Link className={!sp.status ? "pill on" : "pill"} href="/portal/tools/weight-discrepancy/">All {all.length}</Link>
          {Object.entries(STATUS).map(([k, [l]]) => <Link key={k} className={sp.status === k ? "pill on" : "pill"} href={`/portal/tools/weight-discrepancy/?status=${k}`}>{l} {cnt(k)}</Link>)}
        </nav>
        <form method="get" action="/portal/tools/weight-discrepancy/" className="actions">
          {sp.status && <input type="hidden" name="status" value={sp.status} />}
          <input className="input" name="q" placeholder="Search by order ID or AWB" defaultValue={sp.q} aria-label="Search by order ID or AWB" style={{ minWidth: 220 }} />
          <button className="btn btn-sm btn-navy">Search</button>
          {sp.q && <Link className="btn btn-sm btn-outline" href={sp.status ? `/portal/tools/weight-discrepancy/?status=${sp.status}` : "/portal/tools/weight-discrepancy/"}>Clear</Link>}
        </form>
      </div>
      {items.length === 0 ? <div className="card empty"><p className="muted">{all.length ? "Nothing with this status." : "No weight discrepancies. Accurate weights and box sizes keep it that way."}</p></div> : (
        <>
          {/* Desktop / tablet: table */}
          <div className="card p0 tbl-wrap only-desktop"><table className="tbl">
            <thead><tr><th>Discrepancy date</th><th>Order details</th><th>Entered wt. &amp; dims.</th><th>Courier wt.</th><th>Excess wt. &amp; charges</th><th>Evidence</th><th>Status / action</th></tr></thead>
            <tbody>{items.map((x) => (
              <tr key={x.w.id}>
                <td className="small" style={{ whiteSpace: "nowrap" }}>{dt(x.w.createdAt)}</td>
                <td className="small"><OrderIdLink value={x.o.orderNumber} href={portalOrderHref(x.o.id)} /><div className="tiny id-row"><AwbLink value={x.s.awb} href={portalTrackHref(x.s.awb)} />{x.s.awb && <CopyBtn value={x.s.awb} label="AWB" />}</div><div className="tiny muted">{x.s.carrierName}</div></td>
                <td className="small wd-kv"><div>Applied wt: <b>{kg(x.s.chargeableWeightGrams)}</b></div><div>Dead wt: {kg(x.actual || x.w.declaredGrams)}</div><div>Volumetric: {x.vol ? kg(x.vol) : "—"} <span className="tiny muted">(÷ 5000)</span></div>{x.dims && <div className="tiny muted">{x.dims}</div>}{x.c?.before && <div>Wt. charge: {formatINR(x.c.before.total)}</div>}</td>
                <td className="small wd-kv"><div>Charged wt: <b>{kg(x.w.carrierGrams)}</b></div><div>New wt: {kg(x.w.revisedChargeableGrams)}</div>{x.c?.after && <div>New charge: {formatINR(x.c.after.total)}</div>}</td>
                <td className="small wd-kv"><div>Excess wt: <b>{kg(x.excess)}</b></div><div className={`b ${x.fodInfo ? "green" : "t-debit"}`}>Excess charge: {x.charge}</div>{x.chargeNote && <div className="tiny muted">{x.chargeNote}</div>}</td>
                <td className="tiny">{x.evidence}</td>
                <td className="small">
                  <span className={`chip ${x.chip}`}>{x.label}</span>
                  {x.w.resolution && <div className="tiny muted">{x.w.resolution}</div>}
                  {x.due && <div className="tiny muted">{x.due}</div>}
                  {x.form("") && <div className="mt8">{x.form("")}</div>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>

          {/* Phone: one card per shipment, nothing hidden */}
          <div className="only-mobile wd-cards">
            {items.map((x) => (
              <article key={x.w.id} className="card wd-card">
                <div className="wd-card-h">
                  <div className="wd-ids">
                    <OrderIdLink value={x.o.orderNumber} href={portalOrderHref(x.o.id)} />
                    <div className="tiny id-row"><AwbLink value={x.s.awb} href={portalTrackHref(x.s.awb)} />{x.s.awb && <CopyBtn value={x.s.awb} label="AWB" />}</div>
                    <div className="tiny muted">{x.s.carrierName}</div>
                  </div>
                  <span className={`chip ${x.chip}`}>{x.label}</span>
                </div>
                <dl className="wd-grid">
                  <div><dt>Entered actual</dt><dd>{kg(x.actual || x.w.declaredGrams)}</dd></div>
                  <div><dt>Volumetric (÷ 5000)</dt><dd>{x.vol ? kg(x.vol) : "—"}</dd></div>
                  <div><dt>Booked chargeable</dt><dd>{kg(x.s.chargeableWeightGrams)}</dd></div>
                  <div><dt>Courier weight</dt><dd className="b">{kg(x.w.carrierGrams)}</dd></div>
                  <div className="wd-full"><dt>Extra charge</dt><dd className={`b ${x.fodInfo ? "green" : "t-debit"}`}>{x.charge}{x.chargeNote && <div className="tiny muted" style={{ fontWeight: 400 }}>{x.chargeNote}</div>}</dd></div>
                  <div className="wd-full"><dt>Evidence</dt><dd className="tiny">{x.evidence}</dd></div>
                </dl>
                {x.w.resolution && <p className="tiny muted" style={{ margin: "6px 0 0" }}>{x.w.resolution}</p>}
                {x.due && <p className="tiny muted" style={{ margin: "6px 0 0" }}>{x.due}</p>}
                {x.form("-m") && <div className="mt8 wd-form">{x.form("-m")}</div>}
              </article>
            ))}
          </div>
        </>
      )}
    </>
  );
}
