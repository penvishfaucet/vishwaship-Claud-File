import { HelpTip } from "@/components/portal/daily/HelpTip";
import { AwbLink, OrderIdLink, portalOrderHref, portalTrackHref } from "@/components/IdLinks";
import { CallMeSlot } from "@/components/portal/CallMeSlot";
import { PartnerCard } from "@/components/portal/PartnerCard";
import "@/styles/support-chat.css";
import Link from "next/link";
import { and, desc, eq, ilike, inArray, notInArray, or, type SQL } from "drizzle-orm";
import { ChevronLeft, MessageSquarePlus } from "lucide-react";
import { getDb, schema } from "@/server/db/client";
import { SUPPORT_BOXES, isSupportBox, supportBox } from "@/lib/support-boxes";
import { boxNew } from "@/server/support/boxes";
import { portalContext } from "@/server/portal/context";
import { ticketStates } from "@/server/support/state";
import { STATE_HINT, STATE_LABEL, TICKET_TABS, type TicketTab, categoryLabel, isTicketTab } from "@/lib/support";
import { CopyBtn } from "@/components/portal/orders/ui";
import { TicketFilter } from "@/components/portal/support/TicketFilter";

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).replace(/am|pm/, (m) => m.toUpperCase());
const TAB_LABEL: Record<TicketTab, string> = { open: "Open", resolved: "Solved", closed: "Closed", all: "All" };

export default async function TicketsPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; cat?: string }> }) {
  const sp = await searchParams;
  const tab: TicketTab = isTicketTab(sp.tab) ? sp.tab : "open";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const cat = isSupportBox(sp.cat) ? sp.cat : null;
  const ctx = await portalContext();
  await boxNew({ orgId: ctx.org.id, limit: 20 }).catch(() => 0);
  const db = await getDb();
  const T = schema.tickets;
  const conds: SQL[] = [eq(T.orgId, ctx.org.id)];
  if (tab === "open") conds.push(notInArray(T.status, ["resolved", "closed"]));
  if (tab === "resolved") conds.push(inArray(T.status, ["resolved"]));
  if (tab === "closed") conds.push(inArray(T.status, ["closed"]));
  if (q) {
    const bare = q.replace(/^#/, "");
    const like = `%${bare.replace(/[%_\\]/g, "")}%`;
    conds.push(or(ilike(T.number, like), ilike(T.orderNumber, like), ilike(T.awb, like))!);
  }
  // small category filter (owner 2026-12-31): only the kinds this customer has in this tab
  const kinds = (await db.selectDistinct({ box: T.box }).from(T).where(and(...conds))).map((r) => r.box);
  const cats = SUPPORT_BOXES.filter((b) => kinds.includes(b.key) || b.key === cat);
  if (cat) conds.push(eq(T.box, cat));
  const rows = await db.select().from(T).where(and(...conds)).orderBy(desc(T.updatedAt)).limit(100);
  const states = await ticketStates(rows);
  const qs = new URLSearchParams({ ...(tab !== "open" ? { tab } : {}), ...(q ? { q } : {}), ...(cat ? { cat } : {}) }).toString();
  const back = qs ? `?back=${encodeURIComponent(qs)}` : "";
  const tabHref = (t: TicketTab, c: string | null = null) => { const p = new URLSearchParams({ ...(t !== "open" ? { tab: t } : {}), ...(q ? { q } : {}), ...(c ? { cat: c } : {}) }).toString(); return `/portal/support/${p ? `?${p}` : ""}`; };

  return (
    <div className="tk-page tk-wide">
      <PartnerCard orgId={ctx.org.id} />
      <HelpTip screen="support" />
      <header className="tk-top">
        <Link href="/portal/" className="tk-back" aria-label="Back to dashboard"><ChevronLeft size={24} aria-hidden /></Link>
        <h1>Tickets</h1>
        <Link className="tk-raise" href={`/portal/support/new/${back}`}><MessageSquarePlus size={18} aria-hidden /> Raise Ticket</Link>
        <TicketFilter q={q} tab={tab} />
      </header>
      <div className="mb12"><CallMeSlot orgId={ctx.org.id} userId={ctx.session.userId} /></div>
      <nav className="tk-tabs" aria-label="Ticket status">
        {TICKET_TABS.map((t) => <Link key={t} href={tabHref(t)} className={`t-${t}${tab === t ? " on" : ""}`} aria-current={tab === t ? "page" : undefined}>{TAB_LABEL[t]}</Link>)}
      </nav>
      {(cats.length > 1 || cat) && <nav className="tk-cats" aria-label="Category">
        <Link href={tabHref(tab)} className={cat ? "" : "on"} aria-current={cat ? undefined : "page"}>All categories</Link>
        {cats.map((b) => <Link key={b.key} href={tabHref(tab, b.key)} className={cat === b.key ? "on" : ""} aria-current={cat === b.key ? "page" : undefined}>{b.customer}</Link>)}
      </nav>}
      {q && <p className="small muted tk-qnote">Showing {TAB_LABEL[tab].toLowerCase()} tickets matching “{q}”. <Link href={`/portal/support/${tab !== "open" ? `?tab=${tab}` : ""}`} className="link">Clear</Link></p>}
      {rows.length === 0 ? (
        <div className="tk-empty">
          <p>{q ? `No ${tab === "all" ? "" : `${TAB_LABEL[tab].toLowerCase()} `}tickets match “${q}”.` : tab === "open" ? "You have no open tickets." : `No ${tab === "all" ? "" : `${TAB_LABEL[tab].toLowerCase()} `}tickets yet.`}</p>
          <Link className="tk-raise" href={`/portal/support/new/${back}`}><MessageSquarePlus size={18} aria-hidden /> Raise Ticket</Link>
        </div>
      ) : (
        <ul className="tk-list">
          {rows.map((t) => {
            const st = states.get(t.id)!;
            return (
              <li key={t.id} className="tk-card">
                <div className="tk-card-h"><b>#{t.number}</b><span className={`tk-st tks-${st}`}>{STATE_LABEL[st]}</span></div>
                <div className="tiny muted">{STATE_HINT[st].customer}</div>
                <div>{t.box && t.box !== "other" ? supportBox(t.box).customer : categoryLabel(t.category)}</div>
                <div>Order ID: <OrderIdLink value={t.orderNumber} href={portalOrderHref(t.orderId)} /></div>
                <div className="tk-awb">AWB: {t.awb ? <><AwbLink value={t.awb} href={portalTrackHref(t.awb)} /><CopyBtn value={t.awb} label="AWB" /></> : "--"}</div>
                <div className="tk-card-f">
                  <div className="small">Created: {when(t.createdAt)}<br />Updated: {when(t.updatedAt)}</div>
                  <Link className="tk-comment" href={`/portal/support/${t.id}/${back}`}>Add Comment</Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
