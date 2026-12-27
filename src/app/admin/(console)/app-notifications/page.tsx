import { redirect } from "next/navigation";
import { and, eq, gt, ilike, isNull, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { OwnerAlertCard } from "@/components/admin/OwnerAlertCard";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { customerSubscriptions, sendToSubscriptions } from "@/server/push/web-push";
import { newId } from "@/server/util/ids";

export const metadata = { title: "App Notifications — Admin" };
export const dynamic = "force-dynamic";

const back = (q: Record<string, string>) => `/admin/app-notifications/?${new URLSearchParams(q).toString()}`;

/** Finds one customer account by business name, email or mobile (exact match first). */
async function findOrg(q: string) {
  const db = await getDb();
  const t = q.trim();
  if (t.length < 3) return null;
  const digits = t.replace(/\D/g, "").slice(-10);
  const like = `%${t.replace(/[%_\\]/g, (m) => "\\" + m)}%`;
  const rows = await db.selectDistinct({ id: schema.orgs.id, name: schema.orgs.businessName }).from(schema.orgs)
    .leftJoin(schema.users, eq(schema.users.orgId, schema.orgs.id))
    .where(or(eq(schema.orgs.id, t), eq(schema.orgs.merchantId, t), ilike(schema.orgs.businessName, like), eq(sql`lower(${schema.users.email})`, t.toLowerCase()), ...(digits.length === 10 ? [sql`right(regexp_replace(coalesce(${schema.users.mobile}, ''), '\\D', '', 'g'), 10) = ${digits}`] : [])))
    .limit(5);
  return rows.length === 1 ? rows[0] : rows.find((r) => r.name.toLowerCase() === t.toLowerCase()) ?? (rows.length ? { many: rows } : null);
}

/** Owner 2026-12-14: send a notification to every app user, or to one customer. Also saved in their bell. */
async function send(fd: FormData) {
  "use server";
  const s = await requireStaff("notifications.write");
  const title = String(fd.get("title") ?? "").trim().slice(0, 60);
  const body = String(fd.get("body") ?? "").trim().slice(0, 180);
  const link = String(fd.get("link") ?? "").trim();
  const to = String(fd.get("to") ?? "all");
  if (title.length < 3 || body.length < 3) redirect(back({ err: "Write a title and a message." }));
  if (link && !/^\/[\w\-/?=&.%#]*$/.test(link)) redirect(back({ err: "Link must be a Vishwaship page, starting with / (for example /portal/orders/new/)." }));
  const url = link || "/portal/alerts/";
  let orgIds: string[] | "all" = "all";
  if (to === "one") {
    const r = await findOrg(String(fd.get("customer") ?? ""));
    if (!r) redirect(back({ err: "No customer found. Type the business name, email or 10-digit mobile." }));
    if ("many" in r!) redirect(back({ err: `Several customers match: ${r.many.map((x) => x.name).join(", ")}. Type the full business name.` }));
    orgIds = [(r as { id: string }).id];
  }
  const subs = await customerSubscriptions(orgIds);
  const sent = await sendToSubscriptions(subs, { title, body, url, tag: newId("bc") });
  // also in the customer's bell (marked pushed, so the alert sweep never sends it a second time)
  const db = await getDb();
  const targets = orgIds === "all" ? [...new Set(subs.map((x) => x.orgId).filter((x): x is string => !!x))] : orgIds;
  if (targets.length) await db.insert(schema.inAppAlerts).values(targets.map((orgId) => ({ id: newId("al"), orgId, kind: "broadcast", title: `${title} — ${body}`.slice(0, 240), href: url, pushedAt: new Date() })));
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "app_notification.sent", details: { to: orgIds === "all" ? "all" : orgIds[0], title, body, url, devices: subs.length, sent } });
  redirect(back({ ok: `Sent to ${sent} of ${subs.length} phone(s)${to === "one" ? "" : ` across ${targets.length} customer(s)`}. It is also in their Notifications bell.` }));
}

export default async function AppNotifications({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const st = await requireStaff("notifications.read");
  const canSend = can(st.role, "notifications.write");
  const db = await getDb();
  const w = schema.webPushSubscriptions;
  const [{ devices, customers }] = await db.select({ devices: sql<number>`count(*)::int`, customers: sql<number>`count(distinct ${w.orgId})::int` }).from(w)
    .innerJoin(schema.sessions, eq(schema.sessions.id, w.sessionId))
    .where(and(eq(w.kind, "customer"), isNull(w.revokedAt), isNull(schema.sessions.revokedAt), gt(schema.sessions.expiresAt, new Date())));
  const recent = await db.select({ createdAt: schema.auditLog.createdAt, details: schema.auditLog.details }).from(schema.auditLog)
    .where(eq(schema.auditLog.action, "app_notification.sent")).orderBy(sql`${schema.auditLog.createdAt} desc`).limit(10);
  const feedback = await db.select({ f: schema.appFeedback, org: schema.orgs.businessName }).from(schema.appFeedback)
    .leftJoin(schema.orgs, eq(schema.orgs.id, schema.appFeedback.orgId)).orderBy(sql`${schema.appFeedback.createdAt} desc`).limit(50);
  const [fbStats] = await db.select({ n: sql<number>`count(*)::int`, avg: sql<number | null>`round(avg(${schema.appFeedback.rating})::numeric, 1)::float` }).from(schema.appFeedback);
  return (
    <>
      <div className="page-h"><h1>App Notifications</h1></div>
      {can(st.role, "integrations.write") && <OwnerAlertCard />}
      <div className="row wrap mt16" style={{ gap: 12 }}>
        <div className="card" style={{ padding: 16, minWidth: 200 }}><div className="tiny muted">Customers with notifications on</div><div className="b" style={{ fontSize: 26 }}>{customers}</div></div>
        <div className="card" style={{ padding: 16, minWidth: 200 }}><div className="tiny muted">Phones / browsers</div><div className="b" style={{ fontSize: 26 }}>{devices}</div></div>
      </div>
      <section className="card mt16" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Send a notification</h2>
        <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>
          Goes instantly to the phones of customers who turned notifications on in the Vishwaship app (More → Notifications),
          and is saved in their Notifications bell in the portal. Shipment, wallet, COD, KYC and ticket updates are sent automatically — use this for offers and announcements.
        </p>
        {canSend ? (
          <form action={send} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
            <div className="field" style={{ flex: "1 1 160px" }}><label htmlFor="an-to">Send to</label>
              <select id="an-to" name="to" className="input" defaultValue="all"><option value="all">All app users</option><option value="one">One customer</option></select></div>
            <div className="field" style={{ flex: "2 1 260px" }}><label htmlFor="an-c">Customer (only for “One customer”)</label><input id="an-c" name="customer" className="input" maxLength={120} placeholder="Business name, email or mobile" /></div>
            <div className="field" style={{ flex: "1 1 100%" }}><label htmlFor="an-t">Title</label><input id="an-t" name="title" className="input" required minLength={3} maxLength={60} placeholder="e.g. Diwali offer: 10% off on all shipments" /></div>
            <div className="field" style={{ flex: "1 1 100%" }}><label htmlFor="an-b">Message</label><textarea id="an-b" name="body" className="input" required minLength={3} maxLength={180} rows={3} placeholder="e.g. Book before Sunday and save. Tap to create an order." /></div>
            <div className="field" style={{ flex: "1 1 320px" }}><label htmlFor="an-l">Opens page (optional)</label><input id="an-l" name="link" className="input" maxLength={200} placeholder="/portal/orders/new/" /></div>
            <button className="btn btn-orange">Send Notification</button>
          </form>
        ) : <p className="small muted">Your role cannot send notifications.</p>}
        {sp.ok && <p className="small t-credit mt8" role="status">✓ {sp.ok}</p>}
        {sp.err && <p className="small err mt8" role="alert">{sp.err}</p>}
      </section>
      <section className="card mt16" style={{ padding: 18 }} id="feedback">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>App feedback (Beta) — {fbStats.n} received{fbStats.avg ? ` · average ${fbStats.avg} ★` : ""}</h2>
        <p className="small muted" style={{ marginTop: 0 }}>From the Download App page (vishwaship.in/download-app/#feedback). Customers who were signed in show their business name.</p>
        {feedback.length === 0 ? <p className="small muted">No feedback yet.</p> : (
          <div className="table-wrap"><table className="tbl"><thead><tr><th>When</th><th>Rating</th><th>Feedback</th><th>From</th><th>Phone</th></tr></thead><tbody>
            {feedback.map(({ f, org }) => (
              <tr key={f.id}><td className="small">{new Date(f.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                <td className="small" style={{ color: "#f5a524", whiteSpace: "nowrap" }}>{"★".repeat(f.rating)}<span style={{ color: "#c3cad8" }}>{"★".repeat(5 - f.rating)}</span></td>
                <td className="small" style={{ whiteSpace: "pre-wrap", maxWidth: 480 }}>{f.message}</td>
                <td className="small">{org ? <b>{org}</b> : null}{org && <br />}{f.name}{f.contact ? <><br /><span className="muted">{f.contact}</span></> : null}</td>
                <td className="small">{f.phoneOs === "ios" ? "iPhone" : f.phoneOs === "android" ? "Android" : "Other"}</td></tr>
            ))}
          </tbody></table></div>
        )}
      </section>
      {recent.length > 0 && (
        <section className="card mt16" style={{ padding: 18 }}>
          <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Recently sent</h2>
          <div className="table-wrap"><table className="tbl"><thead><tr><th>When</th><th>To</th><th>Title</th><th>Message</th><th>Delivered</th></tr></thead><tbody>
            {recent.map((r, i) => { const d = (r.details ?? {}) as { to?: string; title?: string; body?: string; sent?: number; devices?: number }; return (
              <tr key={i}><td className="small">{new Date(r.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</td><td className="small">{d.to === "all" ? "All app users" : "One customer"}</td><td className="small b">{d.title}</td><td className="small">{d.body}</td><td className="small">{d.sent ?? 0} / {d.devices ?? 0}</td></tr>
            ); })}
          </tbody></table></div>
        </section>
      )}
    </>
  );
}
