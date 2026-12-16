import { redirect } from "next/navigation";
import { Activation } from "@/components/crm2/CrmHome";
import { listCounts } from "@/server/crm2/lists";
import { pageActor } from "@/server/sales360/actor";

export const dynamic = "force-dynamic";
/** Sales360 → Customer activation: registration → KYC → recharge → first shipment. */
export default async function Page() {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  return <Activation counts={await listCounts(a)} work={a.s360 === "executive"} />;
}
