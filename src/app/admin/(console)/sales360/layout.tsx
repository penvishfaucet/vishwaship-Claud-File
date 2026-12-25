import "@/styles/sales360.css";
import "@/styles/crm-app.css";
import "@/styles/crm2.css";
import { BottomNav } from "@/components/crm2/BottomNav";
import { S360Host } from "@/components/crm-app/S360Host";
import { S360Nav, type NavItem } from "@/components/sales360/S360Nav";
import { pageActor } from "@/server/sales360/actor";
import { reconcile } from "@/server/sales360/core";
import { kycWaitingFor } from "@/server/sales360/plans";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sales360 — Vishwaship Admin", manifest: "/crm/manifest.webmanifest" };

/** Sales360 shell: the short menu. Old-CRM / signup / KYC / recharge changes are folded in first. */
export default async function Sales360Layout({ children }: { children: React.ReactNode }) {
  const a = await pageActor();
  await reconcile().catch(() => null);
  const kyc = a.s360 === "finance" ? 0 : (await kycWaitingFor(a).catch(() => [])).length;
  // owner 2026-12-26: only the Simple CRM. The other modules keep their addresses (alerts open them) but are not in any menu.
  const items: NavItem[] = a.s360 === "finance"
    ? [{ href: "/admin/sales360/", label: "Overview" }, { href: "/admin/crm/earnings/", label: "Commission wallet" }, { href: "/admin/sales360/targets/", label: "Targets" }, { href: "/admin/sales360/reports/", label: "Reports" }]
    : [{ href: "/admin/sales360/simple/", label: "Simple CRM" }, { href: "/admin/sales360/simple/?work=1", label: "▶ Start Work" }, { href: "/admin/sales360/accounts/", label: `Customers & plan links${kyc ? ` (${kyc} KYC)` : ""}` },
      { href: "/admin/sales360/calculator/", label: "Rate calculator" }, { href: "/admin/chats/", label: "WhatsApp chats" }];
  return (
    <div className={`s3 ${a.s360 === "finance" ? "" : "s3-app"}`}>
      <div className="s3-top">
        <div><h1>Sales360</h1><p className="s3-sub">{a.s360 === "owner" ? "Owner access" : a.s360 === "manager" ? "Sales manager" : a.s360 === "finance" ? "Finance (reports only)" : "Sales executive"} · {a.name}</p></div>
        {a.s360 !== "finance" && <S360Host owner={a.s360 === "owner"} />}
      </div>
      <S360Nav items={items} />
      {children}
      {a.s360 !== "finance" && <BottomNav uid={a.userId} />}
    </div>
  );
}
