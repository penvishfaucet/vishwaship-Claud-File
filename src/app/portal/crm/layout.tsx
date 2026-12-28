import { CrmFrame } from "@/components/client-crm/Screens";
export const dynamic = "force-dynamic";
export const metadata = { title: "CRM" };
/** The account's own CRM (owner 2026-12-29): module client_crm, on per account in Admin → Customers → Features. */
export default function Layout({ children }: { children: React.ReactNode }) { return <CrmFrame area="portal">{children}</CrmFrame>; }
