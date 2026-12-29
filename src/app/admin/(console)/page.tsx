import { redirect } from "next/navigation";
import { CustomerOverview } from "@/components/admin/CustomerOverview";
import { ownAccountIds } from "@/server/finance/own-accounts";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import Link from "next/link";
import { formatINR } from "@/lib/money";
import { negativeWalletAccounts } from "@/server/wallet-hold";

/**
 * Admin Dashboard: the customer shipments overview only. The Operations tiles, exception queues and recent activity
 * were removed (owner 2026-12-13); the same figures stay on their own pages (All Shipments, NDR, Disputes, Tickets,
 * Finance, Profit & Loss, Audit log).
 */
export default async function AdminDashboard({ searchParams }: { searchParams: Promise<{ days?: string; denied?: string; from?: string; to?: string; customer?: string; q?: string }> }) {
  const sp = await searchParams;
  // sales staff (CRM only) land on their leads
  const me = await requireStaff();
  if (!can(me.role, "shipments.read") && can(me.role, "crm.read")) redirect("/admin/sales360/");
  // the chartered accountant has no shipment access and lands on the GST accounts
  if (!can(me.role, "shipments.read")) redirect(can(me.role, "gst.review") ? "/admin/gst-accounts/" : can(me.role, "staff.attendance") ? "/admin/attendance/" : "/admin/my-day/");
  const s = await requireStaff("shipments.read");
  // the owner's own accounts are left out of the figures (they still show in their own customer pages)
  const own = await ownAccountIds();
  return (
    <>
      {sp.denied && <p className="err mb12" role="alert">Your role doesn’t have access to that section ({sp.denied}).</p>}
      <div className="page-h"><h1>Dashboard</h1></div>
      {can(s.role, "finance.read") && <NegativeWallets />}
      <CustomerOverview sp={sp} contacts={can(s.role, "customers.read")} own={own} />
    </>
  );
}

/** Owner 2026-12-13: accounts whose wallet is below zero — their new bookings are on hold until they recharge. */
async function NegativeWallets() {
  const rows = await negativeWalletAccounts().catch(() => []);
  if (!rows.length) return null;
  const total = rows.reduce((t, r) => t + Math.max(0, -r.balancePaise), 0);
  return (
    <section className="card mb12 bl-red" style={{ padding: "10px 14px" }} aria-label="Negative wallets">
      <div className="small"><b>Negative wallets / held orders: {rows.length} account(s), −{formatINR(total)} owed.</b> They cannot book new shipments until they recharge. Booked shipments go on as normal; the customer gets a warning (popup and WhatsApp). The rest is recovered from COD.</div>
      <div className="small mt8 row wrap" style={{ gap: "4px 14px" }}>
        {rows.map((r) => (
          <Link key={r.orgId} className="link-navy" href={`/admin/customers/${r.orgId}/`}>
            {r.name}: {r.balancePaise < 0 ? `−${formatINR(-r.balancePaise)}` : formatINR(r.balancePaise)}{r.held ? ` · ${r.held} held` : ""}{r.cancelled ? ` (${r.cancelled} auto-cancelled)` : ""}{r.credit ? " · credit ON" : ""}
          </Link>
        ))}
      </div>
    </section>
  );
}
