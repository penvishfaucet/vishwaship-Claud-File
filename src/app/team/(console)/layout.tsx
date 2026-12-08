import "@/styles/team.css";
import { after } from "next/server";
import { TeamShell } from "@/components/team/TeamShell";
import { kickJobsIfIdle } from "@/server/jobs/kick";
import { approvalQueue } from "@/server/team/approvals";
import { requireTeam } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team — Vishwaship", robots: { index: false, follow: false } };

export default async function TeamLayout({ children }: { children: React.ReactNode }) {
  after(() => kickJobsIfIdle());
  const ctx = await requireTeam();
  const pending = (await approvalQueue(ctx).catch(() => [])).filter((a) => a.canDecide).length;
  return <TeamShell ctx={ctx} mock={(await deliveryMode()) === "mock"} pendingApprovals={pending}>{children}</TeamShell>;
}
