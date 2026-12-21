import { teamLabel } from "@/lib/client-daily";
import { and, asc, desc, eq, ilike, inArray, notInArray, or, type SQL } from "drizzle-orm";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { duplicateTarget } from "@/server/support/duplicates";
import { ticketStates } from "@/server/support/state";
import { WAITS_FOR, type WaitsFor, whyOpen, STATE_HINT, STATE_LABEL, STATUS_LABEL, TICKET_TABS, type TicketAttachment, type TicketTab, categoryLabel, customerStatus, isTicketTab } from "@/lib/support";
import { Attachments } from "@/components/portal/support/Attachments";
import { TicketComposer } from "@/components/portal/support/TicketComposer";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { SupportShipmentCard } from "@/components/admin/SupportShipmentCard";
import { AnswerTicket, CarryTicket } from "@/components/admin/SupportAgent";
import { SecureClaimPanel } from "@/components/admin/SecureClaimPanel";
import { secureOfShipment } from "@/server/secure-claims";
import { findSupportShipments, supportShipmentById } from "@/server/admin/awb-lookup";

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Support desk: find a ticket (ID, Order ID, AWB, customer), read the thread, reply with text / file, set Open · Resolved · Closed.
 * Searching an AWB / LR / Order ID also shows the shipment itself (client, receiver, courier, booking partner), with or without a ticket.
 */
export default async function AdminTickets({ searchParams }: { searchParams: Promise<{ open?: string; tab?: string; q?: string; wait?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("tickets.read");
  const tab: TicketTab = isTicketTab(sp.tab) ? sp.tab : "open";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const db = await getDb();
  const T = schema.tickets;
  const conds: SQL[] = [];
  if (tab === "open") conds.push(notInArray(T.status, ["resolved", "closed"]));
  if (tab === "resolved") conds.push(inArray(T.status, ["resolved"]));
  if (tab === "closed") conds.push(inArray(T.status, ["closed"]));
  if (q) { const like = `%${q.replace(/^#/, "").replace(/[%_\\]/g, "")}%`; conds.push(or(ilike(T.number, like), ilike(T.orderNumber, like), ilike(T.awb, like), ilike(schema.orgs.businessName, like), eq(schema.orgs.merchantId, q))!); }
  const all = await db.select({ t: T, o: schema.orgs }).from(T).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId)).where(conds.length ? and(...conds) : undefined).orderBy(desc(T.updatedAt)).limit(200);
  const [openRow] = sp.open ? await db.select({ t: T, o: schema.orgs }).from(T).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId)).where(eq(T.id, sp.open)) : [];
  const msgs = openRow ? await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, openRow.t.id)).orderBy(asc(schema.ticketMessages.createdAt)) : [];
  const states = await ticketStates([...all.map((r) => r.t), ...(openRow ? [openRow.t] : [])]);
  // why each open ticket is not closed, and who it waits for
  const why = new Map(all.map((r) => [r.t.id, whyOpen(r.t, states.get(r.t.id)!)]));
  const wait = tab === "open" && sp.wait && sp.wait in WAITS_FOR ? (sp.wait as WaitsFor) : null;
  const rows = wait ? all.filter((r) => why.get(r.t.id)?.on === wait) : all;
  const openWhy = openRow ? whyOpen(openRow.t, states.get(openRow.t.id)!) : null;
  const same = openRow ? await duplicateTarget(openRow.t) : null;
  const state = openRow ? states.get(openRow.t.id)! : "pending";
  const found = q ? await findSupportShipments(q, 5) : [];
  const ticketShip = openRow?.t.shipmentId && !found.some((f) => f.shipmentId === openRow.t.shipmentId) ? await supportShipmentById(openRow.t.shipmentId)
    : openRow?.t.awb && !openRow.t.shipmentId ? (await findSupportShipments(openRow.t.awb, 1))[0] ?? null : null;
  // Vishwaship Secure claim: insured value and the settle panel
  const secureClaim = openRow && openRow.t.category === "secure_claim" && openRow.t.shipmentId ? await secureOfShipment(openRow.t.orgId, openRow.t.shipmentId) : null;
  const secureSettled = secureClaim ? (await db.select({ id: schema.ledgerEntries.id }).from(schema.ledgerEntries).where(eq(schema.ledgerEntries.idempotencyKey, `secure_claim:${openRow!.t.id}`))).length > 0 : false;
  const [linkedRc] = openRow && openRow.t.category === "wallet_recharge" ? await db.select({ id: schema.recharges.id, n: schema.recharges.requestNumber }).from(schema.recharges).where(eq(schema.recharges.ticketId, openRow.t.id)) : [];
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams({ ...(tab !== "open" ? { tab } : {}), ...(q ? { q } : {}), ...(wait ? { wait } : {}), ...(sp.open ? { open: sp.open } : {}) });
    for (const [k, v] of Object.entries(patch)) { if (v) p.set(k, v); else p.delete(k); }
    const x = p.toString();
    return `/admin/tickets/${x ? `?${x}` : ""}`;
  };

  return (
    <>
      <div className="page-h"><h1>Tickets</h1></div>
      <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
        <nav className="seg-tabs" aria-label="Ticket status">
          {TICKET_TABS.map((t) => <a key={t} href={qs({ tab: t === "open" ? undefined : t, wait: undefined, open: undefined })} className={tab === t ? "on" : ""} aria-current={tab === t ? "page" : undefined}>{t === "all" ? "All" : STATUS_LABEL[t]}</a>)}
        </nav>
        <form className="row" style={{ gap: 6 }} action="/admin/tickets/" role="search">
          {tab !== "open" && <input type="hidden" name="tab" value={tab} />}
          <label className="sr-only" htmlFor="atq">Search tickets</label>
          <input id="atq" name="q" defaultValue={q} className="input" placeholder="AWB, Order ID, Ticket ID or customer" style={{ minWidth: 260 }} />
          <button className="btn btn-sm btn-navy">Search</button>
        </form>
      </div>
      {tab === "open" && all.length > 0 && (
        <nav className="row wrap small" style={{ gap: 8, marginBottom: 12, alignItems: "center" }} aria-label="Who open tickets wait for">
          <span className="muted">Not closed yet, waiting for:</span>
          {(Object.keys(WAITS_FOR) as WaitsFor[]).map((w) => <a key={w} href={qs({ wait: wait === w ? undefined : w, open: undefined })} className={`btn btn-sm ${wait === w ? "btn-navy" : "btn-outline"}`} aria-current={wait === w ? "true" : undefined}>{WAITS_FOR[w]} · {all.filter((r) => why.get(r.t.id)?.on === w).length}</a>)}
        </nav>
      )}
      {found.length > 0 && (
        <div className="col" style={{ gap: 10, marginBottom: 14 }}>
          <p className="small muted" style={{ margin: 0 }}>{found.length === 1 ? "Shipment found" : `${found.length} shipments found`} for “{q}”{rows.length === 0 ? " — no ticket yet" : ""}:</p>
          <div className="grid-2" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 12 }}>
            {found.map((x) => <SupportShipmentCard key={x.shipmentId} x={x} />)}
          </div>
        </div>
      )}
      {q && found.length === 0 && /^[A-Za-z0-9-]{6,}$/.test(q) && rows.length === 0 && <p className="small muted" style={{ marginTop: 0 }}>No shipment or ticket with “{q}”. Check the AWB / Order ID.</p>}
      <div className="split" style={{ gap: 16, alignItems: "start" }}>
        <div className="card p0">
          <ul className="plain-list">
            {rows.length === 0 && <li className="small muted" style={{ padding: 12 }}>No tickets{q ? ` match “${q}”` : ""}.</li>}
            {rows.map(({ t, o }) => {
              const st = customerStatus(t.status);
              return (
                <li key={t.id} style={openRow?.t.id === t.id ? { background: "var(--orange-soft)" } : undefined}>
                  <a className="row between" href={qs({ open: t.id })} style={{ gap: 8 }}>
                    <span style={{ minWidth: 0 }}><b className="small">#{t.number}</b> <span className="small">{categoryLabel(t.category)}</span>
                      <span className="tiny muted" style={{ display: "block" }}>{o.businessName}{t.orderNumber ? ` · ${t.orderNumber}` : ""}{t.awb ? ` · AWB ${t.awb}` : ""} · {when(t.updatedAt)}{t.team ? ` · ${teamLabel(t.team)}${t.priority && t.priority !== "normal" ? ` (${t.priority})` : ""}` : ""}{t.slaDueAt && !t.firstResponseAt && st !== "closed" ? (t.slaDueAt < new Date() ? " · first reply LATE" : ` · reply by ${when(t.slaDueAt)}`) : ""}</span>
                      {why.get(t.id) && <span className="tiny" style={{ display: "block" }}><b>{WAITS_FOR[why.get(t.id)!.on]}:</b> {why.get(t.id)!.why}</span>}</span>
                    <span className={`tk-st tks-${states.get(t.id)}`}>{STATE_LABEL[states.get(t.id)!]}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
        {openRow ? (
          <section className="card col tk-admin" style={{ padding: 14, gap: 10 }} aria-label={`Ticket ${openRow.t.number}`}>
            <AutoRefresh active everyMs={30_000} />
            <div className="row between" style={{ gap: 8 }}>
              <div><h2 style={{ fontSize: 17, margin: 0 }}>Ticket #{openRow.t.number}</h2><p className="tiny muted" style={{ margin: 0 }}>{openRow.o.businessName} · Last update {when(openRow.t.updatedAt)}</p></div>
              <span className={`tk-st tks-${state}`}>{STATE_LABEL[state]}</span>
            </div>
            <p className={`tk-hint tks-${state}`} role="status"><b>{STATE_LABEL[state]}:</b> {STATE_HINT[state].staff}</p>
            {same && <p className="note small" style={{ margin: 0 }}>Same complaint as <a className="link" href={qs({ open: same.id })}><b>#{same.number}</b></a>: the customer was asked to reply there, and it was not sent to the courier again.</p>}
            {openWhy && <p className="small" style={{ margin: 0 }}><b>Why it is not closed:</b> {openWhy.why}<br /><b>Next step ({WAITS_FOR[openWhy.on]}):</b> {openWhy.next}</p>}
            {openWhy && can(s.role, "tickets.write") && <CarryTicket ticketId={openRow.t.id} />}
            <div className="tk-meta" style={{ padding: 0 }}>
              <span><b>Category:</b> {categoryLabel(openRow.t.category)}</span>
              {openRow.t.team && <span><b>Team:</b> {teamLabel(openRow.t.team)}{openRow.t.priority ? ` · ${openRow.t.priority}` : ""}</span>}
              {openRow.t.slaDueAt && <span><b>First reply due:</b> {when(openRow.t.slaDueAt)}{openRow.t.firstResponseAt ? ` · replied ${when(openRow.t.firstResponseAt)}` : openRow.t.slaDueAt < new Date() ? " · LATE" : ""}</span>}
              {openRow.t.orderNumber && <span><b>Order ID:</b> {openRow.t.shipmentId ? <a className="id-link" href={`/admin/shipments/${openRow.t.shipmentId}/`}>{openRow.t.orderNumber}</a> : openRow.t.orderNumber}</span>}
              {openRow.t.awb && <span><b>AWB:</b> {openRow.t.shipmentId ? <a className="id-link mono" href={`/admin/shipments/${openRow.t.shipmentId}/#tracking`}>{openRow.t.awb}</a> : openRow.t.awb}</span>}
            </div>
            {openRow.t.rating != null && <p className="note small" style={{ margin: 0 }}>Customer's rating: <b>{"★".repeat(openRow.t.rating)}{"☆".repeat(5 - openRow.t.rating)}</b> ({openRow.t.rating}/5){openRow.t.feedback ? <> — “{openRow.t.feedback}”</> : null}</p>}
            {ticketShip && <SupportShipmentCard x={ticketShip} />}
            {openRow.t.awb && can(s.role, "tickets.write") && <a className="small link" href={`/admin/support-agent/?tab=complaint&awb=${encodeURIComponent(openRow.t.awb)}`}>Raise a complaint with the courier partner (AI drafts the mail) →</a>}
            {secureClaim && <SecureClaimPanel ticketId={openRow.t.id} invoicePaise={secureClaim.secure.invoicePaise} feePaise={secureClaim.secure.feePrePaise} canSettle={can(s.role, "finance.adjust")} settled={secureSettled} />}
            {linkedRc && <a className="note" href={`/admin/recharges/?id=${linkedRc.id}`}>Manual recharge <b>{linkedRc.n}</b> — open to review the screenshot and approve / reject →</a>}
            <ol className="chat-thread" style={{ padding: 0 }}>
              {msgs.map((m) => {
                const staff = m.authorKind === "staff";
                return (
                  <li key={m.id} className={`chat-msg ${staff ? "me" : "them"}`}>
                    <small className="who">{staff ? `Vishwaship Support${m.clientId?.startsWith("ack_") ? " · auto-reply" : m.authorUserId === "system:support-agent" ? " · AI" : ""}` : openRow.o.businessName}, {when(m.createdAt)}</small>
                    <span>{m.body}{(m.attachments as TicketAttachment[]).length > 0 && <Attachments base={`/api/admin/tickets/${openRow.t.id}/files`} msgId={m.id} files={m.attachments as TicketAttachment[]} />}</span>
                  </li>
                );
              })}
            </ol>
            {can(s.role, "tickets.write") && openRow.t.status !== "closed" && msgs.filter((m) => !m.clientId?.startsWith("ack_") && !m.clientId?.startsWith("raised_")).at(-1)?.authorKind === "customer" && <AnswerTicket ticketId={openRow.t.id} />}
            {can(s.role, "tickets.write")
              ? <TicketComposer ticketId={openRow.t.id} endpoint={`/api/admin/tickets/${openRow.t.id}/reply`} formalEndpoint={`/api/admin/tickets/${openRow.t.id}/formal`} withStatus currentStatus={openRow.t.status} />
              : <p className="small muted">You can read tickets but not reply.</p>}
          </section>
        ) : <div className="card empty"><p className="muted small">Select a ticket to read the conversation and reply.</p></div>}
      </div>
    </>
  );
}
