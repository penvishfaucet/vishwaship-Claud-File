import Link from "next/link";
import { type SQL, and, asc, eq, gt, gte, isNotNull, lte, notInArray, sql } from "drizzle-orm";
import { CrmCallCard, type CallCardLead } from "@/components/admin/CrmCallCard";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { requireStaff } from "@/server/auth/session";
import { isManager, quickMessages, staffNames } from "@/server/crm/leads";
import { getDb, schema } from "@/server/db/client";
import { fmtMinutes, myPresenceToday } from "@/server/crm/presence";
import { CLOSED_STATUSES, CONNECTED_OUTCOMES, istShort, leadConnection, leadPriority, leadTemp, messageKeyFor, waited } from "@/lib/crm";
import { SHOWN } from "@/server/crm/shown";

export const dynamic = "force-dynamic";
export const metadata = { title: "Aaj ka kaam — CRM — Vishwaship Admin" };

type Lead = typeof schema.crmLeads.$inferSelect;

/**
 * Admin → CRM → Aaj ka kaam: one list, in the order to work it.
 *  1. WhatsApp replies waiting · 2. New leads never called (hot first, oldest first) · 3. Follow-ups that are late ·
 *  4. Follow-ups due later today. Each card: call / WhatsApp in one tap, then one tap for the result.
 * Staff see their own leads; the owner / managers see everyone's (or "Mine").
 */
export default async function CrmToday({ searchParams }: { searchParams: Promise<{ who?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("crm.read");
  const manager = isManager(s);
  const mineOnly = !manager || sp.who === "me";
  const db = await getDb();
  const L = schema.crmLeads;
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const dayStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 5.5 * 3600_000);
  const dayEnd = new Date(dayStart.getTime() + 86400_000);
  const scope: SQL[] = [notInArray(L.status, [...CLOSED_STATUSES])];
  if (mineOnly) scope.push(eq(L.assignedTo, s.userId));
  const open = await db.select().from(L).where(and(SHOWN, ...scope)).orderBy(asc(L.createdAt)).limit(1000);
  const names = await staffNames([...new Set(open.map((l) => l.assignedTo).filter(Boolean) as string[])]);
  const messages = await quickMessages();
  const me = await myPresenceToday(s.userId).catch(() => ({ activeMinutes: 0, firstSeenAt: null as Date | null }));

  const pri = (l: Lead) => (l.priority === 1 ? leadPriority(l) : l.priority);
  const wa = open.filter((l) => l.waUnread > 0);
  const seen = new Set(wa.map((l) => l.id));
  const fresh = open.filter((l) => !seen.has(l.id) && l.callAttempts === 0 && (l.status === "new" || l.status === "contacted") && !l.nextFollowUpAt)
    .sort((a, b) => pri(b) - pri(a) || a.createdAt.getTime() - b.createdAt.getTime());
  fresh.forEach((l) => seen.add(l.id));
  const late = open.filter((l) => !seen.has(l.id) && l.nextFollowUpAt && l.nextFollowUpAt <= now).sort((a, b) => pri(b) - pri(a) || a.nextFollowUpAt!.getTime() - b.nextFollowUpAt!.getTime());
  late.forEach((l) => seen.add(l.id));
  const later = open.filter((l) => !seen.has(l.id) && l.nextFollowUpAt && l.nextFollowUpAt > now && l.nextFollowUpAt < dayEnd).sort((a, b) => a.nextFollowUpAt!.getTime() - b.nextFollowUpAt!.getTime());

  // today's score (IST day)
  const A = schema.crmActivities;
  const by = mineOnly ? [eq(A.byUserId, s.userId)] : [];
  const [calls] = await db.select({
    n: sql<number>`count(*)::int`,
    connected: sql<number>`count(*) filter (where ${A.meta}->>'outcome' in (${sql.join(CONNECTED_OUTCOMES.map((o) => sql`${o}`), sql`, `)}))::int`,
    interested: sql<number>`count(*) filter (where ${A.meta}->>'outcome' = 'interested')::int`,
  }).from(A).where(and(eq(A.kind, "call"), gte(A.createdAt, dayStart), ...by));
  const [wsent] = await db.select({ n: sql<number>`count(*)::int` }).from(A).where(and(sql`${A.kind} in ('whatsapp', 'wa_out')`, gte(A.createdAt, dayStart), ...by));
  const [newToday] = await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, gte(L.createdAt, dayStart), ...(mineOnly ? [eq(L.assignedTo, s.userId)] : [])));
  const [won] = await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, eq(L.status, "signed_up"), gte(L.updatedAt, dayStart), ...(mineOnly ? [eq(L.assignedTo, s.userId)] : [])));
  const oldestFresh = fresh.reduce<Date | null>((m, l) => (!m || l.createdAt < m ? l.createdAt : m), null);

  const card = (l: Lead): CallCardLead => ({
    id: l.id, name: l.name, mobile: l.mobile, company: l.company, city: l.city, volume: l.volume, interest: l.interest, campaign: l.campaign, source: l.source,
    priority: pri(l), attempts: l.callAttempts, spoken: !!l.connectedAt, lastNote: l.lastNote, waiting: waited(l.createdAt, now),
    due: l.nextFollowUpAt ? istShort(l.nextFollowUpAt) : null, overdue: !!l.nextFollowUpAt && l.nextFollowUpAt <= now, waUnread: l.waUnread,
    preferredTime: l.preferredTime, owner: manager && !mineOnly ? (l.assignedTo ? names.get(l.assignedTo) ?? "Staff" : "Unassigned") : null,
    temp: leadTemp({ temperature: l.temperature, priority: pri(l) }), connection: leadConnection(l), messagedAt: l.firstMessagedAt ? istShort(l.firstMessagedAt) : null, messageKey: messageKeyFor(l),
  });
  const section = (title: string, hint: string, rows: Lead[], tone?: string) => rows.length > 0 && (
    <section className="mb16" aria-label={title}>
      <h2 className="b" style={{ fontSize: 16, margin: "0 0 4px" }}><span className={tone}>{title}</span> <span className="muted" style={{ fontWeight: 400 }}>({rows.length})</span></h2>
      <p className="tiny muted" style={{ margin: "0 0 8px" }}>{hint}</p>
      <ul className="col" style={{ gap: 10, padding: 0, margin: 0 }}>{rows.slice(0, 40).map((l) => <CrmCallCard key={l.id} l={card(l)} messages={messages} />)}</ul>
    </section>
  );
  const tile = (k: string, v: number | string, sub?: string, bad?: boolean) => (
    <div className="card" style={{ padding: 12 }}><div className="tiny muted">{k}</div><div style={{ fontSize: 22, fontWeight: 700 }} className={bad ? "red" : undefined}>{v}</div>{sub && <div className="tiny muted">{sub}</div>}</div>
  );
  const nothing = !wa.length && !fresh.length && !late.length && !later.length;

  return (
    <>
      <AutoRefresh active everyMs={120_000} />
      <p className="small"><Link className="link" href="/admin/crm/">← CRM Leads</Link></p>
      <div className="page-h"><div><h1>Aaj ka kaam</h1><p className="small muted" style={{ margin: "4px 0 0" }}>Upar se neeche kaam karte jaiye: pehle WhatsApp ke jawab, phir naye leads (Hot pehle), phir late follow-ups. Call ke baad ek button dabaiye — agla call apne aap set ho jata hai.</p></div>
        {manager && <nav className="pills"><Link className={!mineOnly ? "pill on" : "pill"} href="/admin/crm/today/">Sab ke leads</Link><Link className={mineOnly ? "pill on" : "pill"} href="/admin/crm/today/?who=me">Mere leads</Link></nav>}
      </div>
      <p className="tiny" style={{ margin: "0 0 10px" }}>🟢 Aap online hain · aaj ka kaam ka time: <b>{fmtMinutes(me.activeMinutes)}</b>{me.firstSeenAt && <> · aaj shuru: {me.firstSeenAt.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true })}</>} <span className="muted">— aapke calls, WhatsApp aur notes owner ko Team Live me dikhte hain.</span>{manager && <> <Link className="link" href="/admin/crm/team/">Team Live →</Link></>}</p>
      <div className="grid3 mb16" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))" }}>
        {tile("Aaj ke calls", calls?.n ?? 0, `${calls?.connected ?? 0} se baat hui`)}
        {tile("Interested", calls?.interested ?? 0, "aaj ke calls me")}
        {tile("WhatsApp bheje", wsent?.n ?? 0)}
        {tile("Naye leads aaj", newToday?.n ?? 0)}
        {tile("Signed up aaj", won?.n ?? 0)}
        {tile("Bina call ke", fresh.length, oldestFresh ? `sabse purana ${waited(oldestFresh, now)} se` : "sab ko call ho gaya ✅", fresh.length > 0 && !!oldestFresh && now.getTime() - oldestFresh.getTime() > 30 * 60_000)}
      </div>
      {nothing && <div className="card empty"><p>🎉 Aaj ka sab kaam ho gaya. Naya lead aate hi yahan dikhega.</p></div>}
      {section("💬 WhatsApp ke jawab", "In logon ne reply kiya hai — sabse pehle jawab dijiye (24 ghante ke andar free-form message ja sakta hai).", wa)}
      {section("🆕 Naye leads — abhi tak call nahi hua", "Pehle 30 minute me call karne se signup 5 guna zyada hote hain. Hot leads upar hain.", fresh, "red")}
      {section("⏰ Late follow-ups", "Inka time nikal gaya — aaj zaroor call kijiye.", late, "red")}
      {section("📅 Aaj baad me", "Aaj ke baaki follow-ups, time ke hisaab se.", later)}
      <p className="tiny muted">Retry plan: phone nahi uthaya → 3 ghante baad → agle din 11 baje → 2 din baad → 4 din baad. 5 baar bina baat hue lead apne aap “Lost (not reachable)” ho jata hai. Messages badalne ke liye: <Link className="link" href="/admin/crm/messages/">CRM → Messages</Link>.</p>
    </>
  );
}
