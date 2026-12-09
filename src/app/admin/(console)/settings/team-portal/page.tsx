import Link from "next/link";
import { redirect } from "next/navigation";
import { audit } from "@/server/audit";
import { requireStaff } from "@/server/auth/session";
import { deliveryMode, saveTeamSetting, teamSetting } from "@/server/team/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team portal switch — Vishwaship Admin" };
const HERE = "/admin/settings/team-portal/";

/** Owner only: turn the internal team portal (/team, /apply, /candidate) on or off for the live site. Recorded in the Audit Log. */
async function setPortal(fd: FormData) {
  "use server";
  const s = await requireStaff();
  if (s.role !== "owner") redirect("/admin/?denied=owner");
  const on = fd.get("on") === "1";
  const reason = String(fd.get("reason") ?? "").trim().slice(0, 300);
  if (reason.length < 5) redirect(HERE + "?err=" + encodeURIComponent("Write a short reason first."));
  const before = (await teamSetting<{ on?: boolean }>("internal_portal", {})).on === true;
  if (before !== on) {
    await saveTeamSetting("internal_portal", { on });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "team.portal_switch", targetType: "settings", targetId: "internal_portal", details: { before, after: on, reason } });
  }
  redirect(HERE + "?ok=" + encodeURIComponent(on ? "The team portal is now on." : "The team portal is now off."));
}

export default async function TeamPortalSwitch({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const s = await requireStaff();
  if (s.role !== "owner") redirect("/admin/?denied=owner");
  const sp = await searchParams;
  const on = (await teamSetting<{ on?: boolean }>("internal_portal", {})).on === true;
  const mode = await deliveryMode();
  return (
    <>
      <div className="page-h"><div><h1>Team portal switch</h1><p className="small muted" style={{ margin: "4px 0 0" }}>One switch for the internal team portal: staff pages (/team), the careers pages (/apply) and the candidate pages (/candidate). Only the owner can change it. Every change is recorded in the Audit Log.</p></div></div>
      {sp.ok ? <p className="card" role="status" style={{ borderColor: "#1a7f37" }}>{sp.ok}</p> : null}
      {sp.err ? <p className="card" role="alert" style={{ borderColor: "#b42318" }}>{sp.err}</p> : null}
      <div className="card">
        <h2 style={{ marginTop: 0 }}>The team portal is {on ? "ON" : "OFF"}</h2>
        <p className="small">{on ? "Staff who have been given a role can open it. Customers and franchise pages are not affected." : "Nobody can open it. Its background work is stopped. Nothing else on the site is affected, and no data is lost."}</p>
        <p className="small">Messages from the portal: <b>{mode === "mock" ? "Practice mode" : "Live"}</b>. {mode === "mock" ? "Nothing from the portal reaches real people. This is changed inside the portal, under Admin → Automation." : "Emails from the portal are really sent."}</p>
        <form action={setPortal} style={{ display: "grid", gap: 10, maxWidth: 520 }}>
          <input type="hidden" name="on" value={on ? "0" : "1"} />
          <label className="small">Reason<input className="input" type="text" name="reason" required minLength={5} maxLength={300} placeholder={on ? "For example: pausing while we fix something" : "For example: starting with practice mode"} /></label>
          <div><button className="btn btn-orange" type="submit">{on ? "Turn the team portal off" : "Turn the team portal on"}</button></div>
        </form>
        {on ? <p className="small" style={{ marginBottom: 0 }}><Link className="link" href="/team/">Open the team portal</Link></p> : null}
      </div>
    </>
  );
}
