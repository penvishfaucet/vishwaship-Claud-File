import Link from "next/link";
import { notFound } from "next/navigation";
import { LiteSellerForm } from "@/components/portal/lite/LiteForms";
import { LiteMarginButton } from "@/components/portal/lite/LiteMarginButton";
import { formatINR } from "@/lib/money";
import { hasFeature } from "@/server/features";
import { LITE, liteSeller, liteShipments } from "@/server/franchise-lite/service";
import { portalContext } from "@/server/portal/context";

export const metadata = { title: "Franchise Lite" };

/** Franchise Lite (owner 2026-12-26): the account's margin, the details on its bills, and a bill for each shipment. */
export default async function FranchiseLitePage() {
  const ctx = await portalContext();
  if (!(await hasFeature(ctx.org.id, LITE))) notFound();
  const [seller, list] = await Promise.all([liteSeller(ctx.org.id), liteShipments(ctx.org.id)]);
  return (
    <>
      <div className="page-h">
        <div><h1>Franchise Lite</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Set your price, book parcels and give your own bill to your customers.</p></div>
        <div className="actions"><LiteMarginButton /><Link className="btn btn-sm btn-orange" href="/portal/rates/">Check rates</Link></div>
      </div>
      <section className="card mb16" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, margin: "0 0 4px" }}>Customer bills</h2>
        <p className="small muted" style={{ margin: "0 0 12px" }}>Your last 50 parcels. The amounts are your prices.</p>
        {!list.length && <p className="small" style={{ margin: 0 }}>No parcels yet. After a booking you can make its bill here.</p>}
        <div style={{ display: "grid" }}>
          {list.map((x) => (
            <div key={x.id} className="row between wrap" style={{ gap: 10, padding: "12px 0", borderTop: "1px solid var(--line)" }}>
              <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                <b className="small">{x.name || "Customer"}</b>
                <div className="tiny muted" style={{ overflowWrap: "anywhere" }}>{x.carrier}{x.awb ? ` · AWB ${x.awb}` : ""} · Order {x.order} · {x.at.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })}</div>
              </div>
              <div className="row" style={{ gap: 12, alignItems: "center" }}>
                <div style={{ textAlign: "right" }}><b className="small">{formatINR(x.billPaise ?? x.pricePaise)}</b>{x.number && <div className="tiny muted mono">{x.number}</div>}</div>
                <Link className={`btn btn-sm ${x.number ? "btn-outline" : "btn-navy"}`} href={`/portal/franchise-lite/receipt/${x.id}/`}>{x.number ? "Open bill" : "Make bill"}</Link>
              </div>
            </div>
          ))}
        </div>
      </section>
      <section className="card" style={{ padding: 18 }} id="details">
        <h2 className="b" style={{ fontSize: 15, margin: "0 0 12px" }}>Details on my bills</h2>
        <LiteSellerForm initial={seller} />
      </section>
    </>
  );
}
