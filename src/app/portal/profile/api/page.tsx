import Link from "next/link";
import { ApiIntegrationView } from "@/components/portal/ApiIntegrationView";

/** Profile > API Keys — the owner wanted the API inside the Profile section (2026-12-18). */
export default function ProfileApiPage() {
  return (
    <>
      <p className="small mb8"><Link className="link" href="/portal/profile/">← My Profile</Link></p>
      <ApiIntegrationView />
    </>
  );
}
