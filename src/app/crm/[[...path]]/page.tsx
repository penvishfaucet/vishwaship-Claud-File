import { redirect } from "next/navigation";
import { WaveSplash } from "@/components/crm-app/WaveSplash";
import { crmHref } from "@/lib/crm-paths";
import { readSession } from "@/server/auth/session";
import { s360Role } from "@/server/sales360/core";

export const dynamic = "force-dynamic";

/**
 * The CRM app opens here and goes straight into Sales360 (owner 2026-12-15: the app must have the website's Sales360
 * interface). Old /crm/… links in notifications and reports open the matching Sales360 screen.
 */
export default async function CrmPage({ params, searchParams }: { params: Promise<{ path?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { path = [] } = await params;
  const sp = await searchParams;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string") q.set(k, v);
  // installed without our Android app (iPhone, browser install): play the opening animation there
  const splash = sp.source === "app";
  q.delete("source"); q.delete("appv");
  const here = `/crm/${path.map(encodeURIComponent).join("/")}${path.length ? "/" : ""}${q.size ? `?${q}` : ""}`;
  const s = await readSession("staff");
  const go = (to: string) => { if (splash) return <WaveSplash to={to} />; redirect(to); };
  if (!s) return go(`/crm/login/?next=${encodeURIComponent(here)}`);
  if (!s.role) redirect("/team/");
  if (!(await s360Role({ userId: s.userId, role: s.role }))) redirect("/crm/login/?denied=1");
  const to = crmHref(here);
  return go(to.startsWith("/crm/") ? "/admin/sales360/" : to);
}
