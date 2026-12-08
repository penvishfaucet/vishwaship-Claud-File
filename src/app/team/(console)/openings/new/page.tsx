import { RequisitionForm } from "@/components/team/RequisitionForm";
import { Flash, Head } from "@/components/team/ui";
import { listScope } from "@/server/team/authz";
import { listDepartments, staffDirectory } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

export default async function NewOpening({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("requisition", "create");
  const sc = listScope(ctx, "requisition", "create");
  const deps = (await listDepartments()).filter((d) => d.active && (sc.all || sc.departmentIds.includes(d.id)));
  return <><Head title="New hiring request" sub="Step 1 of hiring. After you send it, the Super Admin approves the headcount." /><Flash sp={sp} />
    <RequisitionForm departments={deps} managers={await staffDirectory()} showBand /></>;
}
