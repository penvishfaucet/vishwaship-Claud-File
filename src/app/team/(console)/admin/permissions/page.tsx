import Link from "next/link";
import { Back, Flash, Head } from "@/components/team/ui";
import { ACTIONS, RESOURCES, ROLE_KEYS, SCOPES, roleLabel } from "@/lib/team/permissions";
import { matrixSetAction } from "@/server/team/actions";
import { can } from "@/server/team/authz";
import { rolePermissions } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

const SCOPE_LABEL: Record<string, string> = { none: "No", self: "Own record", assigned: "Assigned to them", team: "Their team", department: "Their department", company: "Whole company" };
export default async function Permissions({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; role?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("permission", "view");
  const role = (ROLE_KEYS as readonly string[]).includes(sp.role ?? "") ? sp.role! : "hr_manager";
  const perms = await rolePermissions(ctx, role);
  const edit = can(ctx, "permission", "edit") && role !== "super_admin";
  const back = `/team/admin/permissions/?role=${role}`;
  return (
    <>
      <Head title="Permissions" sub="What each role can do, and how far it reaches. Stored as data: changes apply at once, with no code change." />
      <Flash sp={sp} />
      <nav className="tm-tabs" aria-label="Roles">{ROLE_KEYS.map((r) => <Link key={r} href={`/team/admin/permissions/?role=${r}`} aria-current={r === role ? "page" : undefined}>{roleLabel(r)}</Link>)}</nav>
      {role === "super_admin" ? <p className="tm-card tm-muted">The Super Admin role has every permission across the company and cannot be changed.</p> : null}
      {RESOURCES.map((res) => { const mine = perms.filter((p) => p.resource === res.key); return (
        <details className="tm-more" key={res.key}><summary>{res.label} <span className="tm-small tm-muted">— {mine.length ? mine.map((p) => p.action).join(", ") : "no access"}</span></summary>
          <table className="tm-table"><thead><tr><th>Action</th><th>Reach</th>{edit ? <th>Change</th> : null}</tr></thead><tbody>
            {ACTIONS.map((a) => { const cur = mine.find((p) => p.action === a)?.scope ?? "none"; return (
              <tr key={a}><td data-l="Action">{a}</td><td data-l="Reach">{SCOPE_LABEL[cur]}</td>
                {edit ? <td><form action={matrixSetAction} className="tm-row"><Back value={back} /><input type="hidden" name="roleKey" value={role} /><input type="hidden" name="resource" value={res.key} /><input type="hidden" name="action" value={a} />
                  <select name="scope" defaultValue={cur} aria-label={`Reach for ${a} on ${res.label}`} style={{ maxWidth: 190 }}>{["none", ...SCOPES].map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}</select>
                  <input type="text" name="reason" placeholder="Reason" aria-label="Reason" required style={{ maxWidth: 200 }} /><button className="tm-btn alt sm" type="submit">Save</button></form></td> : null}</tr>); })}
          </tbody></table></details>); })}
      <p className="tm-small tm-muted">You can only give a permission you hold yourself. Changing a permission asks you to confirm it is you.</p>
    </>
  );
}
