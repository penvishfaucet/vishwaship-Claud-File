import { redirect } from "next/navigation";
import { RulesScreen } from "@/components/crm2/RulesScreen";
import { crm2Settings } from "@/server/crm2/settings";
import { pageActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";

export const dynamic = "force-dynamic";
/** Sales360 → Work rules (owner and managers). */
export default async function Page() {
  if (!isMgr(await pageActor())) redirect("/admin/sales360/");
  return <RulesScreen settings={await crm2Settings()} />;
}
