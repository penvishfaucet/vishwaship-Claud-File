import { FranchiseShell } from "@/components/franchise/FranchiseShell";
import { franchiseLogout } from "@/server/franchise/auth-actions";
import { requireFranchise } from "@/server/franchise/session";
import { PAGE_PERM, canSee } from "@/lib/franchise-perms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Franchise — Vishwaship", robots: { index: false } };

export default async function FranchiseLayout({ children }: { children: React.ReactNode }) {
  const { session, franchise, owner, perms, role } = await requireFranchise();
  const pages = Object.keys(PAGE_PERM).filter((h) => canSee(h, perms, owner));
  return (
    <FranchiseShell pages={pages} user={{ name: session.name, role: owner ? "Franchise owner" : `Staff · ${role}` }} franchise={{ code: franchise.code, name: franchise.businessName, status: franchise.status }} logout={franchiseLogout}>
      {children}
    </FranchiseShell>
  );
}
