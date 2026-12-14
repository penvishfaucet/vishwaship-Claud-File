import { redirect } from "next/navigation";
import { readSession } from "@/server/auth/session";
import { s360Role } from "@/server/sales360/core";
import { CrmApp } from "@/components/crm-app/CrmApp";

export const dynamic = "force-dynamic";

/** Every screen of the CRM app; the client app picks the screen from the URL. The server checks the login and role. */
export default async function CrmPage({ params }: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await params;
  const s = await readSession("staff");
  if (!s) redirect(`/crm/login/?next=${encodeURIComponent(`/crm/${path.join("/")}${path.length ? "/" : ""}`)}`);
  if (!s.role) redirect("/team/");
  const r = await s360Role({ userId: s.userId, role: s.role });
  if (!r) redirect("/crm/login/?denied=1");
  return <CrmApp me={{ id: s.userId, name: s.name, role: r }} />;
}
