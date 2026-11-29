import { cookies } from "next/headers";
import { CopyButton } from "@/components/franchise/FranchiseShell";
import { FR_PERMS, FR_ROLES, franchiseAllowed, type FrPerm } from "@/lib/franchise-perms";
import { addFranchiseStaff, toggleFranchiseStaff, updateFranchiseStaff } from "@/server/franchise/franchise-actions";
import { requireFranchise } from "@/server/franchise/session";
import { teamOf } from "@/server/franchise/team";
import { day } from "../parts";

export const dynamic = "force-dynamic";
const FLASH = "vs_frt_link"; // set by the team actions, valid 5 minutes

function PermBoxes({ allowed, checked, idp }: { allowed: FrPerm[]; checked: readonly string[]; idp: string }) {
  return (
    <fieldset className="col" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
      <legend className="tiny muted" style={{ marginBottom: 4 }}>For “Custom” — tick what this person may do</legend>
      {allowed.map((p) => <label key={p} className="check small" htmlFor={`${idp}-${p}`}><input id={`${idp}-${p}`} type="checkbox" name="perm" value={p} defaultChecked={checked.includes(p)} /> {FR_PERMS[p]}</label>)}
    </fieldset>
  );
}

/** Franchise → Team: the owner adds staff logins and decides what each may see and do. */
export default async function FranchiseTeam({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const { franchise: f } = await requireFranchise("owner");
  const sp = await searchParams;
  const allowed = franchiseAllowed(f.permissions);
  const team = await teamOf(f.id);
  const flash = (await cookies()).get(FLASH)?.value;
  const [flashEmail, flashLink] = flash ? [flash.slice(0, flash.indexOf("|")), flash.slice(flash.indexOf("|") + 1)] : [null, null];
  const active = f.status === "active";
  return (
    <>
      <div className="page-h"><div><h1>Team</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Give your staff their own login. Each person sees only what you allow, and never more than Vishwaship allows your franchise. Every change is recorded.</p></div></div>
      {sp.ok && <p className="ok-box small mb12" role="status">{sp.ok}</p>}
      {sp.err && <p className="err-box small mb12" role="alert">{sp.err}</p>}
      {flashLink && (
        <div className="card mb12" style={{ padding: 14 }}>
          <div className="small b mb8">Set-password link for {flashEmail}</div>
          <div className="row wrap" style={{ gap: 8 }}><input className="input mono" readOnly value={flashLink} aria-label="Set-password link" style={{ flex: "1 1 260px", width: "auto" }} /><CopyButton text={flashLink} /></div>
          <p className="tiny muted mt8">Send it to them on WhatsApp or email yourself. It works once, for 72 hours, and is shown here only for 5 minutes.</p>
        </div>
      )}

      <div className="card p0 mb12"><div className="card-h"><b>Staff</b></div>
        {team.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No staff yet. You are the only login.</p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Name</th><th>Access</th><th>Login</th><th></th></tr></thead>
            <tbody>{team.map(({ m, name, email, hasPassword, must }) => {
              const perms = (m.permissions as string[]) ?? [];
              return (
                <tr key={m.id}>
                  <td className="small"><b>{name}</b><div className="tiny muted">{email} · added {day(m.createdAt)}</div></td>
                  <td className="small" style={{ minWidth: 260 }}>
                    <details><summary className="link">{FR_ROLES[m.role as keyof typeof FR_ROLES]?.label ?? m.role} · {perms.length} permission{perms.length === 1 ? "" : "s"}</summary>
                      <ul className="tiny" style={{ margin: "6px 0", paddingLeft: 16 }}>{perms.length ? perms.map((p) => <li key={p}>{FR_PERMS[p as FrPerm] ?? p}</li>) : <li>Dashboard only</li>}</ul>
                      {active && m.active && <form action={updateFranchiseStaff} className="col" style={{ gap: 8 }}>
                        <input type="hidden" name="id" value={m.id} />
                        <div className="field"><label htmlFor={`r-${m.id}`}>Role</label><select id={`r-${m.id}`} name="role" className="select" defaultValue={m.role}>{Object.entries(FR_ROLES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
                        <PermBoxes allowed={allowed} checked={perms} idp={`p-${m.id}`} />
                        <button className="btn btn-sm btn-outline">Save access</button>
                      </form>}
                    </details>
                  </td>
                  <td className="small">{!m.active ? <span className="chip c-failed">Off</span> : !hasPassword || must ? <span className="chip c-draft">Invited</span> : <span className="chip c-active">Active</span>}</td>
                  <td>{active && <form action={toggleFranchiseStaff}><input type="hidden" name="id" value={m.id} /><input type="hidden" name="email" value={email ?? ""} /><input type="hidden" name="on" value={m.active ? "0" : "1"} />
                    <button className={`btn btn-sm ${m.active ? "btn-ghost" : "btn-outline"}`}>{m.active ? "Turn off" : "Turn on (new link)"}</button></form>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </div>

      {active ? (
        <div className="card" style={{ padding: 16, maxWidth: 640 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Add a staff member</h2>
          <form action={addFranchiseStaff} className="col" style={{ gap: 10 }}>
            <div className="row wrap" style={{ gap: 10 }}>
              <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor="sn">Name</label><input id="sn" name="name" className="input" maxLength={80} required /></div>
              <div className="field" style={{ flex: "1 1 220px" }}><label htmlFor="se">Email (their login)</label><input id="se" name="email" type="email" className="input" maxLength={160} required /></div>
            </div>
            <div className="field" style={{ maxWidth: 260 }}><label htmlFor="sr">Role</label><select id="sr" name="role" className="select" defaultValue="operations">{Object.entries(FR_ROLES).map(([k, v]) => <option key={k} value={k}>{v.label}{v.perms.length ? ` — ${v.perms.length} permissions` : ""}</option>)}</select></div>
            <ul className="tiny muted" style={{ margin: 0, paddingLeft: 16 }}>{Object.entries(FR_ROLES).filter(([k]) => k !== "custom").map(([k, v]) => <li key={k}><b>{v.label}:</b> {v.perms.map((p) => FR_PERMS[p as FrPerm]).join(", ")}</li>)}</ul>
            <PermBoxes allowed={allowed} checked={[]} idp="new" />
            <button className="btn btn-orange" style={{ alignSelf: "flex-start" }}>Add and get set-password link</button>
          </form>
        </div>
      ) : <p className="note small">The team can be changed only while your franchise is active.</p>}
    </>
  );
}
