import { BrandLogo } from "@/components/BrandLogo";
import Link from "next/link";
import { roleLabel } from "@/lib/team/permissions";
import { T } from "@/lib/team/strings";
import { can, type TeamContext } from "@/server/team/authz";
import { DEP, inDepartment } from "@/server/team/dept/core";
import { previewAction } from "@/server/team/actions";
import { staffLogout } from "@/server/auth/actions";
import { NavLinks, type NavGroup } from "./NavLinks";

/** Role-aware navigation: a person only sees pages they can open. The server still checks every page. */
export function TeamShell({ ctx, mock, pendingApprovals, children }: { ctx: TeamContext; mock: boolean; pendingApprovals: number; children: React.ReactNode }) {
  const n = T.nav;
  const wider = (resource: string) => ctx.grants.some((g) => g.resource === resource && g.action === "view" && g.scope === "company");
  const work = [
    can(ctx, "owner_dashboard", "view") && { href: "/team/owner/", label: n.owner },
    { href: "/team/", label: n.myDay },
    can(ctx, "task", "view") && { href: "/team/tasks/", label: n.tasks },
    can(ctx, "call", "view") && { href: "/team/calls/", label: n.calls },
    can(ctx, "attendance", "view") && { href: "/team/attendance/", label: n.attendance },
    can(ctx, "leave", "view") && { href: "/team/leave/", label: n.leave },
    can(ctx, "announcement", "view") && { href: "/team/announcements/", label: n.announcements },
    can(ctx, "expense", "view") && { href: "/team/expenses/", label: n.expenses },
    { href: "/team/me/", label: n.me },
    can(ctx, "approval", "view") && { href: "/team/approvals/", label: n.approvals, count: pendingApprovals },
  ].filter(Boolean) as NavGroup["items"];
  const team = [
    can(ctx, "team", "view") && { href: "/team/manager/", label: n.manager },
    can(ctx, "staffing", "view") && { href: "/team/staffing/", label: n.staffing },
    wider("request") && { href: "/team/requests/", label: n.requests },
    can(ctx, "payslip", "create") && { href: "/team/payslips/", label: n.payslips },
  ].filter(Boolean) as NavGroup["items"];
  const depts = [
    can(ctx, "probation", "view") && { href: "/team/hr/", label: n.hr },
    can(ctx, "campaign", "view", { departmentId: DEP.marketing }) && { href: "/team/marketing/", label: n.marketing },
    inDepartment(ctx, "sales") && can(ctx, "lead", "view", { departmentId: DEP.sales, assignedUserIds: [ctx.userId] }) && { href: "/team/sales/", label: n.sales },
    (can(ctx, "payroll", "view") || can(ctx, "payable", "view") || can(ctx, "finance_report", "view")) && { href: "/team/finance/", label: n.finance },
    can(ctx, "flow", "view") && { href: "/team/flows/", label: n.flows },
  ].filter(Boolean) as NavGroup["items"];
  const hiring = [
    can(ctx, "hiring", "view") && { href: "/team/hiring/", label: n.overview },
    can(ctx, "requisition", "view") && { href: "/team/openings/", label: n.openings },
    can(ctx, "application", "view") && { href: "/team/candidates/", label: n.candidates },
    can(ctx, "interview", "view") && { href: "/team/interviews/", label: n.interviews },
    can(ctx, "offer", "view") && { href: "/team/offers/", label: n.offers },
    can(ctx, "kyc", "view") && { href: "/team/onboarding/", label: n.onboarding },
    can(ctx, "template", "view") && { href: "/team/templates/", label: n.templates },
    can(ctx, "report", "view") && { href: "/team/reports/", label: n.reports },
  ].filter(Boolean) as NavGroup["items"];
  const admin = [
    can(ctx, "staff_signup", "view") && { href: "/team/joiners/", label: n.joiners },
    can(ctx, "permission", "view") && { href: "/team/admin/people/", label: n.people },
    can(ctx, "permission", "view") && { href: "/team/admin/permissions/", label: n.permissions },
    can(ctx, "department", "view") && { href: "/team/admin/departments/", label: n.departments },
    can(ctx, "automation", "view") && { href: "/team/admin/automation/", label: n.automation },
    can(ctx, "audit", "view") && { href: "/team/admin/audit/", label: n.audit },
    can(ctx, "permission", "edit") && { href: "/team/admin/settings/", label: n.settings },
    can(ctx, "data", "view") && { href: "/team/admin/data/", label: n.data },
  ].filter(Boolean) as NavGroup["items"];
  const groups: NavGroup[] = [{ title: n.work, items: work }, ...(team.length ? [{ title: n.team, items: team }] : []), ...(depts.length ? [{ title: n.departmentsWork, items: depts }] : []), ...(hiring.length ? [{ title: n.hiring, items: hiring }] : []), ...(admin.length ? [{ title: n.admin, items: admin }] : [])];
  return (
    <div className="tm">
      <a className="tm-skip" href="#tm-main">Skip to content</a>
      <header className="tm-top">
        <Link className="tm-brand" href="/team/" aria-label={T.portalName}><BrandLogo height={30} onDark /><span className="tm-brand-label">Team</span></Link>
        <div className="tm-who"><div>{ctx.name}</div><div style={{ opacity: 0.8 }}>{ctx.roles.map((r) => roleLabel(r.key)).join(", ")}</div></div>
        {ctx.legacyRole ? <Link href="/admin/" className="tm-small">{n.adminConsole}</Link> : null}
        <form action={staffLogout}><button type="submit">{n.signOut}</button></form>
      </header>
      {ctx.preview ? <div className="tm-banner preview" role="status">You are previewing the portal as <b>{roleLabel(ctx.preview.role)}</b>. This view is read-only.<form action={previewAction}><input type="hidden" name="role" value="" /><button className="tm-btn sm alt" type="submit">Leave preview</button></form></div> : null}
      {mock ? <div className="tm-banner sim" role="status">{T.simulatedBanner}</div> : null}
      <div className="tm-wrap">
        {groups.length ? <nav className="tm-nav" aria-label="Team portal"><NavLinks groups={groups} menuLabel={n.menu} /></nav> : <div />}
        <main className="tm-main" id="tm-main">{children}</main>
      </div>
    </div>
  );
}
