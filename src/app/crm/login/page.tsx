import { redirect } from "next/navigation";
import { readSession } from "@/server/auth/session";
import { CrmLoginForm } from "@/components/crm-app/Login";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in — Vishwaship CRM" };

export default async function CrmLogin({ searchParams }: { searchParams: Promise<{ next?: string; denied?: string }> }) {
  const q = await searchParams;
  const s = await readSession("staff");
  if (s?.role && !q.denied) redirect(q.next?.startsWith("/crm/") ? q.next : "/crm/");
  return <CrmLoginForm next={q.next ?? "/crm/"} denied={!!q.denied} />;
}
