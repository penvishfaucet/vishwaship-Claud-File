import { redirect } from "next/navigation";
import { readPendingStaff, readSession } from "@/server/auth/session";
import { crmHref, safeCrmNext } from "@/lib/crm-paths";
import { CrmLoginForm } from "@/components/crm-app/Login";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in — Vishwaship CRM" };

export default async function CrmLogin({ searchParams }: { searchParams: Promise<{ next?: string; denied?: string }> }) {
  const q = await searchParams;
  const s = await readSession("staff");
  const next = safeCrmNext(q.next);
  if (s?.role && !q.denied) redirect(crmHref(next));
  if (!s && (await readPendingStaff())) redirect(`/admin/mfa/?next=${encodeURIComponent(next)}`);
  return <CrmLoginForm next={next} denied={!!q.denied} />;
}
