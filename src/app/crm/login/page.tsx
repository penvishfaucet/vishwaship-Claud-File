import { redirect } from "next/navigation";
import { pendingStaffStep, readSession } from "@/server/auth/session";
import { crmHref, safeCrmNext } from "@/lib/crm-paths";
import { CrmLoginForm } from "@/components/crm-app/Login";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in — Vishwaship CRM" };

export default async function CrmLogin({ searchParams }: { searchParams: Promise<{ next?: string; denied?: string }> }) {
  const q = await searchParams;
  const s = await readSession("staff");
  const next = safeCrmNext(q.next);
  if (s?.role && !q.denied) redirect(crmHref(next));
  const step = s ? null : await pendingStaffStep();
  if (step) redirect(step === "/admin/mfa/" ? `${step}?next=${encodeURIComponent(next)}` : step);
  return <CrmLoginForm next={next} denied={!!q.denied} />;
}
