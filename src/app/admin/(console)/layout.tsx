import { AdminShell } from "@/components/admin/AdminShell";
import { after } from "next/server";
import { kickJobsIfIdle } from "@/server/jobs/kick";
import { staffLogout } from "@/server/auth/actions";
import { can, permissionsOf } from "@/server/auth/rbac";
import { crmToday } from "@/server/crm/leads";
import { requireStaff } from "@/server/auth/session";
import { agreementWaiting } from "@/server/staff-joining";
import { myDay, needsCheckIn } from "@/server/staff-attendance";
import { redirect } from "next/navigation";
import { markStaffAlertsSeen, staffBell } from "@/server/admin/alerts";
import { weightCounts } from "@/server/weight/courier-dispute";
import { pendingSummary } from "@/server/support/notify";
import { PendingTicketsPopup } from "@/components/admin/PendingTicketsPopup";
import { RenewalAlerts } from "@/components/admin/RenewalAlerts";
import { renewalAlerts } from "@/server/admin/renewals";
import { WorkPill } from "@/components/sales360/WorkPill";
import { StaffHeartbeat } from "@/components/admin/StaffHeartbeat";
import { SupportChatWatcher } from "@/components/support-chat/AdminInbox";
import { staffUnread } from "@/server/support/chat";
import { supportActor } from "@/server/support/access";
import { s360Role, stageCounts } from "@/server/sales360/core";

/** The "N tickets pending" corner popup: paused by the owner 2026-12-22. The red count on Tickets in the menu stays. */
const PENDING_TICKETS_POPUP: boolean = false;

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Vishwaship" };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // keep tracking / emails moving even if the host paused the background loop (runs after the page is sent)
  after(() => kickJobsIfIdle());
  const s = await requireStaff();
  // Staff with selfie attendance start their day first (owner 2026-12-26). A fault here never locks anybody out.
  if (await needsCheckIn(s).catch(() => false)) redirect("/admin/my-day/");
  // Support Chat: the ticket permission, or a box given to this person (owner 2026-12-31)
  const support = await supportActor(s).catch(() => null);
  // Speed (2026-12-17): the counts are asked side by side, not one after another
  const [bell, wc, crm, newLeads, tk, chats, renewals, toSign, day] = await Promise.all([
    staffBell().catch(() => ({ items: [], unseen: 0, pendingRecharges: 0 })),
    weightCounts().catch(() => ({ open: 0, disputed: 0 })),
    can(s.role, "crm.read") ? crmToday(s, 0).catch(() => ({ dueCount: 0, waCount: 0 })) : { dueCount: 0, waCount: 0 },
    // Sales360 → Leads: green count of new leads not worked yet (owner 2026-12-13: instead of the reminders on the Dashboard)
    s360Role(s).then(async (s360) => (s360 ? (await stageCounts({ userId: s.userId, role: s.role, s360 }, { view: "all" })).new ?? 0 : 0)).catch(() => 0),
    can(s.role, "tickets.read") ? pendingSummary().catch(() => null) : null,
    support ? staffUnread(support).catch(() => null) : null,
    // plans / domains / SSL about to run out (Admin → Plans & Renewals): strip from 7 days, popup from 2 days before
    can(s.role, "integrations.read") ? renewalAlerts().catch(() => []) : [],
    agreementWaiting(s.userId).catch(() => false),
    s.role === "owner" ? null : myDay(s.userId).catch(() => null),
  ]);
  const navBadges = {
    ...(chats?.chats ? { "/admin/support-chat/": { n: chats.chats, tone: "green" as const, title: `${chats.chats} chat(s) with new customer messages` } } : {}),
    ...(tk?.count ? { "/admin/tickets/": { n: tk.count, tone: "red" as const, title: `${tk.count} ticket(s) pending · ${tk.waiting} waiting for our reply` } } : {}),
    "/admin/disputes/": wc.disputed ? { n: wc.disputed, tone: "red" as const, title: `${wc.disputed} client dispute(s) to review` } : { n: wc.open, tone: "green" as const, title: `${wc.open} open weight discrepancies` },
    // one CRM entry in the menu (owner 2026-12-26): new leads first, else what is due today
    "/admin/sales360/": newLeads ? { n: newLeads, tone: "green" as const, title: `${newLeads} new lead(s) waiting` } : { n: crm.dueCount + crm.waCount, tone: "red" as const, title: `${crm.dueCount} follow-up(s) due today · ${crm.waCount} lead(s) with new WhatsApp replies` },
  };
  return (
    <AdminShell user={{ name: s.name, role: s.role }} allowed={permissionsOf(s.role)} logout={staffLogout} bell={bell} markSeen={markStaffAlertsSeen} navBadges={navBadges} extra={support ? ["/admin/support-chat/"] : []}>
      <RenewalAlerts alerts={renewals} />
      {toSign && <p className="note small" role="status">Your staff agreement is ready. <a className="link" href="/admin/joining/">Read and sign it</a></p>}
      {day?.row?.checkInAt && !day.row.checkOutAt && <p className="hr-strip" role="status"><span>Working since {day.row.checkInAt.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })}</span><a href="/admin/my-day/">Leaving? Take the exit selfie</a></p>}
      {children}
      <WorkPill uid={s.userId} />
      {!s.impersonatorId && <StaffHeartbeat />}
      {support && <SupportChatWatcher />}
      {PENDING_TICKETS_POPUP && tk && can(s.role, "tickets.write") && tk.count > 0 && <PendingTicketsPopup count={tk.count} waiting={tk.waiting} oldestSince={tk.oldest?.since ?? null} />}
    </AdminShell>
  );
}
