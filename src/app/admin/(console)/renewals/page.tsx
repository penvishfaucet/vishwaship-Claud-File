import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { ALERT_BANNER_DAYS, ALERT_POPUP_DAYS, type Renewal, type RenewalKind, daysLeft, readRenewals, refreshRenewals, writeRenewals } from "@/server/admin/renewals";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plans & Renewals — Vishwaship Admin" };
const HERE = "/admin/renewals/";
const KINDS: Record<RenewalKind, string> = { domain: "Domain", ssl: "SSL certificate", hosting: "Hosting", database: "Database", other: "Other" };
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const back = (q: string) => redirect(HERE + "?" + q);

async function writer() {
  const s = await requireStaff();
  if (!can(s.role, "integrations.write")) back("err=" + encodeURIComponent("You can view this page but not change it."));
  return s;
}

async function saveItem(fd: FormData) {
  "use server";
  const s = await writer();
  const id = String(fd.get("id") ?? "");
  const items = await readRenewals();
  const r = items.find((x) => x.id === id);
  if (!r) back("err=" + encodeURIComponent("Not found"));
  const date = String(fd.get("renewsOn") ?? "").trim();
  if (date && !isDate(date)) back("err=" + encodeURIComponent("Pick a valid date"));
  const before = r!.renewsOn;
  if (!r!.auto) {
    r!.renewsOn = date || null;
    const every = Number(fd.get("renewsEvery"));
    r!.renewsEvery = every === 1 || every === 12 ? every : undefined;
    if (r!.renewsEvery && !date) back("err=" + encodeURIComponent("Set the next renewal date first"));
  }
  r!.note = String(fd.get("note") ?? "").trim().slice(0, 300) || undefined;
  const url = String(fd.get("url") ?? "").trim();
  r!.url = /^https:\/\//.test(url) ? url.slice(0, 300) : undefined;
  await writeRenewals(items);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "renewals.updated", targetType: "settings", targetId: id, details: { name: r!.name, before, after: r!.renewsOn, renewsEvery: r!.renewsEvery ?? null } });
  revalidatePath("/admin/", "layout");
  back("ok=" + encodeURIComponent(`${r!.name} saved`));
}

async function renewed(fd: FormData) {
  "use server";
  const s = await writer();
  const id = String(fd.get("id") ?? "");
  const months = Number(fd.get("months") ?? 12);
  const items = await readRenewals();
  const r = items.find((x) => x.id === id);
  if (!r || r.auto || !r.renewsOn) back("err=" + encodeURIComponent("Set the date first"));
  const d = new Date(r!.renewsOn + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + (months === 1 ? 1 : 12));
  const before = r!.renewsOn;
  r!.renewsOn = d.toISOString().slice(0, 10);
  await writeRenewals(items);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "renewals.renewed", targetType: "settings", targetId: id, details: { name: r!.name, before, after: r!.renewsOn } });
  revalidatePath("/admin/", "layout");
  back("ok=" + encodeURIComponent(`${r!.name}: next date ${r!.renewsOn}`));
}

async function addItem(fd: FormData) {
  "use server";
  const s = await writer();
  const name = String(fd.get("name") ?? "").trim().slice(0, 120);
  const kind = String(fd.get("kind") ?? "other") as RenewalKind;
  const date = String(fd.get("renewsOn") ?? "").trim();
  if (name.length < 3) back("err=" + encodeURIComponent("Write the service name"));
  if (date && !isDate(date)) back("err=" + encodeURIComponent("Pick a valid date"));
  const items = await readRenewals();
  const item: Renewal = { id: "c" + Date.now().toString(36), name, kind: KINDS[kind] ? kind : "other", renewsOn: date || null, auto: false };
  const url = String(fd.get("url") ?? "").trim();
  if (/^https:\/\//.test(url)) item.url = url.slice(0, 300);
  items.push(item);
  await writeRenewals(items);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "renewals.added", targetType: "settings", targetId: item.id, details: { name, renewsOn: item.renewsOn } });
  revalidatePath("/admin/", "layout");
  back("ok=" + encodeURIComponent(`${name} added`));
}

async function removeItem(fd: FormData) {
  "use server";
  const s = await writer();
  const id = String(fd.get("id") ?? "");
  const items = await readRenewals();
  const r = items.find((x) => x.id === id);
  if (!r || r.auto) back("err=" + encodeURIComponent("Automatic items cannot be removed"));
  await writeRenewals(items.filter((x) => x.id !== id));
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "renewals.removed", targetType: "settings", targetId: id, details: { name: r!.name } });
  revalidatePath("/admin/", "layout");
  back("ok=" + encodeURIComponent(`${r!.name} removed`));
}

async function checkNow() {
  "use server";
  await writer();
  await refreshRenewals();
  revalidatePath("/admin/", "layout");
  back("ok=" + encodeURIComponent("Domain and SSL dates checked"));
}

function Status({ d, autoRenews }: { d: number | null; autoRenews?: boolean }) {
  if (d === null) return <span className="small muted">No date</span>;
  if (autoRenews) return <span style={{ background: "#e8f5ec", color: "#1a7f37", padding: "3px 8px", borderRadius: 999, fontWeight: 700, fontSize: 12, whiteSpace: "nowrap" }}>{d <= 0 ? "Auto-renews today" : `Auto-renews in ${d} day${d === 1 ? "" : "s"}`}</span>;
  const [bg, fg, t] = d < 0 ? ["#b42318", "#fff", `Ran out ${-d} day(s) ago`] : d <= ALERT_POPUP_DAYS ? ["#b42318", "#fff", d === 0 ? "Today" : `${d} day(s) left`]
    : d <= ALERT_BANNER_DAYS ? ["#fff4e5", "#7a4100", `${d} days left`] : d <= 30 ? ["#fffbe6", "#7a5b00", `${d} days left`] : ["#e8f5ec", "#1a7f37", `${d} days left`];
  return <span style={{ background: bg, color: fg, padding: "3px 8px", borderRadius: 999, fontWeight: 700, fontSize: 12, whiteSpace: "nowrap" }}>{t}</span>;
}

export default async function RenewalsPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const s = await requireStaff();
  if (!can(s.role, "integrations.read")) redirect("/admin/?denied=1");
  const sp = await searchParams;
  const edit = can(s.role, "integrations.write");
  const items = await readRenewals();
  return (
    <>
      <div className="page-h"><div>
        <h1>Plans &amp; Renewals</h1>
        <p className="small muted" style={{ margin: "4px 0 0", maxWidth: 820 }}>
          Every paid service the website needs, with the date it runs out. From {ALERT_BANNER_DAYS} days before, a strip shows on top of every admin page;
          from {ALERT_POPUP_DAYS} days before, a popup on every page until the date here is updated. Domain and SSL dates are read automatically every 6 hours.
          A service marked &ldquo;Auto-renews&rdquo; gives no alert: you get one email 2 days before the charge, and the date moves on by itself. If a payment fails, the provider (e.g. Hostinger) emails you.
        </p>
      </div>
      {edit && <form action={checkNow}><button className="btn" type="submit">Check domain &amp; SSL dates now</button></form>}
      </div>
      {sp.ok ? <p className="card" role="status" style={{ borderColor: "#1a7f37" }}>{sp.ok}</p> : null}
      {sp.err ? <p className="card" role="alert" style={{ borderColor: "#b42318" }}>{sp.err}</p> : null}
      <div className="card" style={{ overflowX: "auto" }}>
        <table className="table">
          <thead><tr><th>Service</th><th>Runs out on</th><th>Status</th><th>Details</th>{edit && <th />}</tr></thead>
          <tbody>
            {items.map((r) => {
              const d = daysLeft(r.renewsOn);
              return (
                <tr key={r.id}>
                  <td><b>{r.name}</b><div className="tiny muted">{KINDS[r.kind]}{r.auto ? " · checked automatically" : ""}</div></td>
                  <td>
                    {r.auto || !edit ? <span>{r.renewsOn ?? "—"}</span> : (
                      <form action={saveItem} id={`f-${r.id}`} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input type="hidden" name="id" value={r.id} />
                        <input className="input" type="date" name="renewsOn" defaultValue={r.renewsOn ?? ""} aria-label={`${r.name} runs out on`} style={{ width: 160 }} />
                        <select className="input select" name="renewsEvery" defaultValue={r.renewsEvery ?? ""} aria-label={`${r.name} renewal`} style={{ width: 190 }}>
                          <option value="">I renew it by hand</option><option value="1">Auto-renews every month</option><option value="12">Auto-renews every year</option>
                        </select>
                        <input type="hidden" name="note" value={r.note ?? ""} />
                        <input type="hidden" name="url" value={r.url ?? ""} />
                        <button className="btn btn-sm" type="submit">Save</button>
                      </form>
                    )}
                  </td>
                  <td><Status d={d} autoRenews={!!r.renewsEvery} /></td>
                  <td className="small">
                    {r.note && <div>{r.note}</div>}
                    {r.url && <a className="link" href={r.url} target="_blank" rel="noopener">Renewal page</a>}
                    {r.auto && r.checkedAt && <div className="tiny muted">Checked {new Date(r.checkedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</div>}
                    {r.error && <div className="tiny" style={{ color: "#b42318" }}>Last check failed: {r.error}</div>}
                    {!r.auto && !r.renewsOn && r.kind !== "database" && <div className="tiny" style={{ color: "#b42318" }}>Set the date so you get the alert.</div>}
                  </td>
                  {edit && (
                    <td style={{ whiteSpace: "nowrap" }}>
                      {!r.auto && r.renewsOn && !r.renewsEvery && (
                        <form action={renewed} style={{ display: "inline-flex", gap: 4 }}>
                          <input type="hidden" name="id" value={r.id} />
                          <button className="btn btn-sm" type="submit" name="months" value="12" title="Paid for another year: moves the date 1 year ahead">Renewed +1 yr</button>
                          <button className="btn btn-sm" type="submit" name="months" value="1" title="Paid for another month: moves the date 1 month ahead">+1 month</button>
                        </form>
                      )}
                      {!r.auto && r.id.startsWith("c") && (
                        <form action={removeItem} style={{ display: "inline" }}>
                          <input type="hidden" name="id" value={r.id} />
                          <button className="link small" type="submit" style={{ marginLeft: 8, color: "#b42318" }}>Remove</button>
                        </form>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {edit && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Add a service</h2>
          <form action={addItem} style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", alignItems: "end" }}>
            <label className="small">Name<input className="input" name="name" required minLength={3} maxLength={120} placeholder="For example: Backblaze storage" /></label>
            <label className="small">Type<select className="input select" name="kind" defaultValue="other">{(Object.keys(KINDS) as RenewalKind[]).filter((k) => k !== "ssl").map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}</select></label>
            <label className="small">Runs out on<input className="input" type="date" name="renewsOn" /></label>
            <label className="small">Renewal page (https://…)<input className="input" name="url" placeholder="https://" /></label>
            <div><button className="btn btn-orange" type="submit">Add</button></div>
          </form>
        </div>
      )}
    </>
  );
}
