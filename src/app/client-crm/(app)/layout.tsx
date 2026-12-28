import { after } from "next/server";
import { CrmFrame } from "@/components/client-crm/Screens";
import { clientStaffLogout } from "@/server/client-crm/auth-actions";
import { kickJobsIfIdle } from "@/server/jobs/kick";
export const dynamic = "force-dynamic";
export const metadata = { title: "CRM", robots: { index: false, follow: false } };
/** CRM for a customer account's own sales staff: their login opens only these pages, never the portal. */
export default function Layout({ children }: { children: React.ReactNode }) {
  after(() => kickJobsIfIdle());
  return <div className="vs" style={{ minHeight: "100dvh" }}><main className="cc-page"><CrmFrame area="staff" logout={<form action={clientStaffLogout}><button className="s3-btn sm">Sign out</button></form>}>{children}</CrmFrame></main></div>;
}
