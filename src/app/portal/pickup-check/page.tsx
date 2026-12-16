import Link from "next/link";
import { CallMeSlot } from "@/components/portal/CallMeSlot";
import { PickupGuaranteeCard } from "@/components/portal/PickupGuaranteeCard";
import { openQuestions } from "@/server/pickup-guarantee";
import { portalContext } from "@/server/portal/context";

/** "Did the courier collect your parcel?" for every parcel of the account still waiting (Pickup Guarantee). */
export default async function PickupCheck() {
  const ctx = await portalContext();
  const list = await openQuestions(ctx.org.id);
  return (
    <>
      <div className="page-h"><div><h1>Was it picked up?</h1><p className="small muted" style={{ margin: "4px 0 0" }}>If the courier did not come, we will change the courier. Your old charge comes back to your wallet first.</p></div></div>
      <div className="col" style={{ gap: 12 }}>
        {list.map((v) => <PickupGuaranteeCard key={`${v.shipmentId}-${v.status}`} v={v} showOrder />)}
        {list.length === 0 && <section className="card" style={{ padding: 16 }}><p style={{ marginTop: 0 }}>Nothing to answer right now.</p><Link className="btn btn-sm btn-orange" href="/portal/orders/">Go to Orders</Link></section>}
        <CallMeSlot orgId={ctx.org.id} userId={ctx.session.userId} topic="pickup" />
      </div>
    </>
  );
}
