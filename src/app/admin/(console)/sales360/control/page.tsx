import { redirect } from "next/navigation";
import { ControlScreen } from "@/components/crm2/ControlScreen";
import { pageActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";

export const dynamic = "force-dynamic";
/** Sales360 → Sales control (owner and managers). */
export default async function Page() {
  if (!isMgr(await pageActor())) redirect("/admin/sales360/");
  return <ControlScreen />;
}
