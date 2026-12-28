import { ConnectScreen } from "@/components/client-crm/Screens";
export default function Page({ searchParams }: { searchParams: Promise<{ err?: string; pages?: string }> }) { return <ConnectScreen area="portal" searchParams={searchParams} />; }
