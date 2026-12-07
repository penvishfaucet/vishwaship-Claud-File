import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { StatusChip } from "@/lib/status";
import { COURIER_REMINDER_AFTER_MS, type CourierSend, courierIssueLabel } from "@/lib/courier-tickets";
import type { TicketAttachment } from "@/lib/support";
import { listCourierTickets, openCourierTicketCounts, partnerMailSettings, ticketPartners } from "@/server/support/courier-tickets";
import { CourierTicketActions, PartnerBadge, PartnerMailRow } from "@/components/admin/CourierTickets";

const when = (d: Date | string) => new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** Support addresses partners publish (shown as a hint only; staff save the address their account manager confirms). */
const HINT: Record<string, string> = { velocity: "support.shipping@velocity.in" };

/**
 * Courier Tickets: every ticket Vishwaship raised with a booking partner (Velocity, Shipmozo, Delhivery B2B/B2C,
 * Shiprocket, Shipora X, Shypfy …), which partner and courier each AWB went through, reminders after 48 h,
 * and each partner's support e-mail. Tickets are raised from a shipment page (Raise ticket with …).
 */
export default async function CourierTickets({ searchParams }: { searchParams: Promise<{ tab?: string; p?: string; q?: string }> }) {
  const sp = await searchParams;
  const s = await requireStaff("tickets.read");
  const write = can(s.role, "tickets.write");
  const tab = sp.tab === "closed" || sp.tab === "all" ? sp.tab : "open";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const partners = await ticketPartners();
  const provider = partners.some((x) => x.provider === sp.p) ? sp.p : undefined;
  const [rows, counts, mail] = await Promise.all([listCourierTickets({ status: tab, provider, q }), openCourierTicketCounts(), partnerMailSettings()]);
  const now = Date.now();
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams({ ...(tab !== "open" ? { tab } : {}), ...(provider ? { p: provider } : {}), ...(q ? { q } : {}) });
    for (const [k, v] of Object.entries(patch)) { if (v) p.set(k, v); else p.delete(k); }
    const x = p.toString();
    return `/admin/courier-tickets/${x ? `?${x}` : ""}`;
  };
  const totalOpen = Object.values(counts).reduce((t, n) => t + n, 0);
  const missingMail = partners.filter((x) => !mail[x.provider]?.to.length);

  return (
    <>
      <div className="page-h"><h1>Courier Tickets</h1></div>
      <p className="small muted" style={{ margin: "0 0 12px" }}>
        Tickets we raise <b>with the courier partner</b> about an AWB. To raise one, open the shipment (search its AWB in All Shipments or Tickets) and press <b>Raise ticket with …</b>.
        It is e-mailed to that partner&apos;s support address with the AWB, courier, pickup &amp; delivery city/state, your note and proof files.
      </p>
      {missingMail.length > 0 && <p className="small t-bad" style={{ margin: "0 0 12px" }}>Support e-mail not saved for: {missingMail.map((x) => x.name).join(", ")} — <a className="link" href="#partner-emails">add below</a>.</p>}

      <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
        <nav className="seg-tabs" aria-label="Ticket status">
          {(["open", "closed", "all"] as const).map((t) => <a key={t} href={qs({ tab: t === "open" ? undefined : t })} className={tab === t ? "on" : ""} aria-current={tab === t ? "page" : undefined}>{t === "open" ? `Open (${totalOpen})` : t === "closed" ? "Closed" : "All"}</a>)}
        </nav>
        <form className="row" style={{ gap: 6 }} action="/admin/courier-tickets/" role="search">
          {tab !== "open" && <input type="hidden" name="tab" value={tab} />}
          {provider && <input type="hidden" name="p" value={provider} />}
          <label className="sr-only" htmlFor="ctq">Search courier tickets</label>
          <input id="ctq" name="q" defaultValue={q} className="input" placeholder="AWB, CT number, partner ticket # or client" style={{ minWidth: 260 }} />
          <button className="btn btn-sm btn-navy">Search</button>
        </form>
      </div>
      <nav className="row wrap" style={{ gap: 6, marginBottom: 12 }} aria-label="Partner">
        <a className={`btn btn-sm ${!provider ? "btn-navy" : "btn-soft"}`} href={qs({ p: undefined })}>All partners</a>
        {partners.map((x) => <a key={x.provider} className={`btn btn-sm ${provider === x.provider ? "btn-navy" : "btn-soft"}`} href={qs({ p: x.provider })}>{x.name}{counts[x.provider] ? ` (${counts[x.provider]})` : ""}</a>)}
      </nav>

      <section className="card mb16" style={{ padding: 0 }}>
        {rows.length === 0 ? <p className="small muted" style={{ padding: 16, margin: 0 }}>No {tab === "all" ? "" : `${tab} `}courier tickets{provider || q ? " for this filter" : ""}.</p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Ticket</th><th>AWB</th><th>Booked via → courier</th><th>Client</th><th>Issue</th><th>E-mails</th><th>Status</th>{write && <th>Action</th>}</tr></thead>
            <tbody>{rows.map((t) => {
              const sends = (t.sends as CourierSend[]) ?? [];
              const last = sends[sends.length - 1];
              const overdue = t.status === "open" && !!last && now - new Date(last.at).getTime() > COURIER_REMINDER_AFTER_MS;
              const files = (t.attachments as TicketAttachment[]) ?? [];
              return (
                <tr key={t.id}>
                  <td><div className="mono b">{t.number}</div><div className="tiny muted">{when(t.createdAt)}</div>{t.partnerRef && <div className="tiny">Partner #<span className="mono">{t.partnerRef}</span></div>}</td>
                  <td><a className="id-link mono" href={`/admin/shipments/${t.shipmentId}/#courier-ticket`}>{t.awb ?? "—"}</a><div className="mt8"><StatusChip status={t.shipmentStatus} /></div></td>
                  <td><PartnerBadge partner={t.partnerName} courier={t.carrierName} /></td>
                  <td className="small">{t.clientName}</td>
                  <td className="small"><b>{courierIssueLabel(t.issue)}</b>{t.note && <div className="tiny muted" style={{ maxWidth: 260, whiteSpace: "pre-wrap" }}>{t.note}</div>}
                    {files.length > 0 && <div className="tiny">{files.map((f, i) => <a key={i} className="link" href={`/api/admin/courier-tickets/${t.id}/file?i=${i}`} target="_blank" rel="noreferrer" style={{ marginRight: 8 }}>📎 {f.name}</a>)}</div>}</td>
                  <td className="small">{last ? <>
                    <div className={overdue ? "ct-overdue" : undefined}>Last {when(last.at)}{overdue ? " · no update in 48 h" : ""}</div>
                    <div className="tiny muted">{sends.length} e-mail{sends.length > 1 ? "s" : ""} · {last.to.join(", ")}</div>
                  </> : <span className="t-bad tiny">Not sent{t.lastError ? `: ${t.lastError}` : ""}</span>}</td>
                  <td className="small">{t.status === "open" ? <b className="t-warn">Open</b> : <span className="t-ok">Closed{t.closedAt ? ` · ${when(t.closedAt)}` : ""}</span>}</td>
                  {write && <td><CourierTicketActions id={t.id} status={t.status} partnerRef={t.partnerRef} sent={sends.length > 0} overdue={overdue} lastError={t.lastError} /></td>}
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </section>

      <section className="card" id="partner-emails" style={{ padding: 16, scrollMarginTop: 80 }}>
        <h2 className="h3" style={{ marginTop: 0 }}>Partner e-mails</h2>
        <p className="small muted" style={{ margin: "0 0 8px" }}>Where each partner&apos;s tickets are sent. Save it once per partner — ask your account manager for the right support / escalation address. Leave “To” empty and save to remove.</p>
        {partners.length === 0 && <p className="small muted">No shipping accounts yet.</p>}
        {partners.map((x) => write
          ? <PartnerMailRow key={x.provider} provider={x.provider} name={x.name} to={mail[x.provider]?.to.join(", ") ?? ""} cc={mail[x.provider]?.cc.join(", ") ?? ""} hint={HINT[x.provider]} />
          : <div key={x.provider} className="small" style={{ padding: "6px 0" }}><b>{x.name}</b>: {mail[x.provider]?.to.join(", ") || <span className="muted">not set</span>}</div>)}
      </section>
    </>
  );
}
