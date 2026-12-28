import { LeadScreen } from "@/components/client-crm/Screens";
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <LeadScreen area="staff" id={(await params).id} />; }
