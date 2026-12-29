import { CrmFrame } from "@/components/client-crm/Screens";
export const dynamic = "force-dynamic";
export const metadata = { title: "CRM" };
/** The account's own CRM (owner 2026-12-29): module client_crm, on for every customer since 2026-12-30; Admin → Customers → Features can switch it off. */
export default function Layout({ children }: { children: React.ReactNode }) { return <CrmFrame area="portal">{children}</CrmFrame>; }
