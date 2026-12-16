import { redirect } from "next/navigation";
import { WorkScreen } from "@/components/crm2/WorkScreen";
import { pageActor } from "@/server/sales360/actor";

export const dynamic = "force-dynamic";
/** Sales360 → Start Work: one customer at a time. */
export default async function Page({ searchParams }: { searchParams: Promise<{ cat?: string }> }) {
  const a = await pageActor();
  if (a.s360 === "finance") redirect("/admin/sales360/");
  return <WorkScreen userId={a.userId} cat={(await searchParams).cat ?? ""} />;
}
