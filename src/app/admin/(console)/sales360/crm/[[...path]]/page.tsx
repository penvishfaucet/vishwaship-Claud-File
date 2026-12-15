import { redirect } from "next/navigation";
import { S360Screens } from "@/components/crm-app/S360Screens";
import { pageActor } from "@/server/sales360/actor";

export const dynamic = "force-dynamic";

/** Sales360 → Live team & control / Follow-ups & promises: live team, delays, bulk assign, meetings, reports. */
export default async function CrmScreens() {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  return <S360Screens me={{ id: a.userId, name: a.name, role: a.s360 }} />;
}
