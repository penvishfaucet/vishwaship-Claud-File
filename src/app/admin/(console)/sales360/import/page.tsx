import { redirect } from "next/navigation";
import { ImportScreen } from "@/components/crm2/ImportScreen";
import { pageActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";

export const dynamic = "force-dynamic";
/** Sales360 → Import leads from Excel / CSV (owner and managers). */
export default async function Page() {
  if (!isMgr(await pageActor())) redirect("/admin/sales360/");
  return <ImportScreen />;
}
