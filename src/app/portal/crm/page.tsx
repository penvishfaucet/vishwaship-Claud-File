import { HomeScreen, type HomeParams } from "@/components/client-crm/Screens";
export default function Page({ searchParams }: { searchParams: HomeParams }) { return <HomeScreen area="portal" searchParams={searchParams} />; }
