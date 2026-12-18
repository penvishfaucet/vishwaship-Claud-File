import "@/styles/sales360.css";
import "@/styles/crm-app.css";
import "@/styles/crm2.css";
import { BottomNav, MoreMenu } from "@/components/crm2/BottomNav";
import { S360Host } from "@/components/crm-app/S360Host";
import { S360Nav, type NavItem } from "@/components/sales360/S360Nav";
import { can } from "@/server/auth/rbac";
import { pageActor } from "@/server/sales360/actor";
import { isMgr, reconcile } from "@/server/sales360/core";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sales360 — Vishwaship Admin", manifest: "/crm/manifest.webmanifest" };

/** Sales360 shell: module bar + global lead search. Old-CRM / signup / KYC / recharge changes are folded in first. */
export default async function Sales360Layout({ children }: { children: React.ReactNode }) {
  const a = await pageActor();
  await reconcile().catch(() => null);
  const mgr = isMgr(a);
  const items: NavItem[] = [
    ...(a.s360 === "finance" ? [] : [{ href: "/admin/sales360/simple/", label: "⭐ Simple CRM" }]),
    { href: "/admin/sales360/", label: "Overview" },
    ...(a.s360 === "finance" ? [] : [
      { href: "/admin/sales360/work/", label: "Start Work" },
      { href: "/admin/sales360/leads/", label: "Lead Workspace" },
      { href: "/admin/sales360/activation/", label: "Customer activation" },
      { href: "/admin/sales360/calls/", label: "Call tracker" },
      { href: "/admin/sales360/pipeline/", label: "Pipeline" },
      { href: "/admin/sales360/tasks/", label: "My tasks" },
      { href: "/admin/sales360/crm/followups/", label: "Follow-ups & promises", group: ["followups", "meetings", "commitments", "daily", "leaderboard", "me", "bell", "settings", ...(mgr ? [] : ["remarks", "negligence", "reports", "team"])] },
    ]),
    ...(mgr ? [{ href: "/admin/sales360/control/", label: "Sales control" }, { href: "/admin/sales360/crm/team/", label: "Live team & control", group: ["team", "negligence", "leads", "remarks", "attendance", "timeline", "reports"] }, { href: "/admin/sales360/team/", label: "Sales team & assignment" }] : []),
    // existing modules until their Sales360 screens ship
    ...(a.s360 === "finance" ? [] : [{ href: "/admin/sales360/inbox/", label: "WhatsApp inbox" }]),
    { href: "/admin/crm/earnings/", label: "Commission wallet" },
    ...(can(a.role, "crm.manage") ? [{ href: "/admin/crm/sales/", label: "Commission settings" }] : []),
    ...(mgr ? [{ href: "/admin/sales360/meta/", label: "Meta ads" }] : []),
    ...(mgr ? [{ href: "/admin/sales360/automation/", label: "Automation" }, { href: "/admin/sales360/rules/", label: "Work rules" }, { href: "/admin/sales360/import/", label: "Import leads" }] : []),
    ...(a.s360 === "finance" ? [] : [{ href: "/admin/sales360/calendar/", label: "Calendar" }, { href: "/admin/sales360/quotations/", label: "Quotations" }]),
    { href: "/admin/sales360/targets/", label: "Targets" },
    ...(a.s360 === "finance" ? [] : [{ href: "/admin/sales360/retention/", label: "Retention" }]),
    { href: "/admin/sales360/reports/", label: "Reports" },
    ...(a.s360 === "finance" ? [] : [{ href: "/admin/sales360/day/", label: "Day summary" }]),
    ...(can(a.role, "audit.read") ? [{ href: "/admin/audit/", label: "Audit log" }] : []),
    ...(a.s360 === "finance" ? [] : [{ href: "/admin/crm/", label: "Old CRM (archive)" }]),
  ];
  return (
    <div className={`s3 ${a.s360 === "finance" ? "" : "s3-app"}`}>
      <div className="s3-top">
        <div><h1>Sales360</h1><p className="s3-sub">{a.s360 === "owner" ? "Owner access" : a.s360 === "manager" ? "Sales manager" : a.s360 === "finance" ? "Finance (reports only)" : "Sales executive"} · {a.name}</p></div>
        {a.s360 !== "finance" && <MoreMenu items={items} />}
        {a.s360 !== "finance" && <S360Host owner={a.s360 === "owner"} />}
        {a.s360 !== "finance" && (
          <form className="s3-search" action="/admin/sales360/leads/" role="search">
            <input className="input" name="q" placeholder="Search name, mobile, email, #VS-1048…" aria-label="Search leads" />
            <button className="s3-btn sm">Search</button>
          </form>
        )}
      </div>
      <S360Nav items={items} />
      {children}
      {a.s360 !== "finance" && <BottomNav />}
    </div>
  );
}
