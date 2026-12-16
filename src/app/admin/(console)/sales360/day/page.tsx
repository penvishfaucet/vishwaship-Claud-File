import { redirect } from "next/navigation";
import { DayScreen } from "@/components/crm2/ControlScreen";
import { istDayKey } from "@/lib/crm2";
import { pageActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";

export const dynamic = "force-dynamic";
/** Sales360 → Day summary: own day, or any salesperson for managers. */
export default async function Page({ searchParams }: { searchParams: Promise<{ user?: string }> }) {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  const u = (await searchParams).user;
  return <DayScreen user={isMgr(a) && u ? u : a.userId} today={istDayKey()} />;
}
