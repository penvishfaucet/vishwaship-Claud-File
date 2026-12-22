import { HelpTip } from "@/components/portal/daily/HelpTip";
import { CopyBtn } from "@/components/portal/orders/ui";
import { AwbLink, OrderIdLink, portalOrderHref, portalTrackHref } from "@/components/IdLinks";
import Link from "next/link";
import { and, desc, eq, inArray } from "drizzle-orm";
import { NdrActions } from "@/components/portal/NdrActions";
import { carrierLogo } from "@/lib/site";
import { StatusChip } from "@/lib/status";
import { getDb, schema } from "@/server/db/client";
import { portalContext } from "@/server/portal/context";
import { NdrAiCalling } from "@/components/portal/NdrAiCalling";
import { aiCallingEnabled, canAskAgain, ndrCallCredits, ndrCallSettings, type CasePayload } from "@/server/ndr/service";
import { bolnaAccount } from "@/server/ndr/ai-call";
import { NdrWhatsapp } from "@/components/portal/NdrWhatsapp";
import { creditCost, ndrWhatsappOn, whatsappMode } from "@/server/whatsapp/service";

const WA_TEXT: Record<string, string> = { sent: "WhatsApp sent", failed: "WhatsApp not sent", skipped: "WhatsApp not sent" };
const CALL_TEXT: Record<string, string> = { queued: "AI call queued", calling: "AI calling the buyer…", completed: "AI call done", no_answer: "Buyer did not pick up", failed: "AI call failed", skipped: "AI call not made" };
const OUTCOME: Record<string, string> = { reattempt: "Buyer wants the parcel", rto: "Buyer does not want it", unclear: "Answer unclear" };

const over = (s: string) => ["delivered", "cancelled", "lost"].includes(s) || s.startsWith("rto");

export default async function NdrPage({ searchParams }: { searchParams: Promise<{ tab?: string; status?: string }> }) {
  const sp = await searchParams;
  // owner 2026-12-02: tabs like the courier panel — NDR, NDR Delivered, RTO, RTO Delivered; automation below the table
  const view = (["ndr", "ndr_delivered", "rto", "rto_delivered"] as const).find((v) => v === sp.tab) ?? "ndr";
  const tab = view.startsWith("rto") ? "rto" : "ndr";
  const ctx = await portalContext();
  const db = await getDb();
  const rows = await db.select({ c: schema.ndrCases, s: schema.shipments, o: schema.orders }).from(schema.ndrCases)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.ndrCases.shipmentId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .where(and(eq(schema.ndrCases.orgId, ctx.org.id), eq(schema.ndrCases.kind, tab))).orderBy(desc(schema.ndrCases.createdAt));
  const done = (st: string) => (tab === "ndr" ? st === "delivered" : st === "rto_delivered");
  const newest = new Set<string>(); // the last failed attempt of each parcel: only that one can be asked again
  const seen = new Set<string>();
  for (const r of rows) if (!seen.has(r.s.id)) { seen.add(r.s.id); newest.add(r.c.id); }
  const mailIds = rows.map((r) => ((r.c.requestPayload ?? {}) as CasePayload).mailId).filter((x): x is string => !!x);
  const M = schema.supportAgentMessages, E = schema.partnerEscalations;
  const mails = new Map((mailIds.length ? await db.select({ id: M.id, status: M.status, sentAt: M.sentAt, repliedAt: E.lastReplyAt, ticketId: E.ticketId }).from(M).innerJoin(E, eq(E.id, M.escalationId)).where(inArray(M.id, mailIds)) : []).map((m) => [m.id, m]));
  const when = (d: Date | string) => new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const tabCount = { all: rows.filter((r) => !done(r.s.status)).length, delivered: rows.filter((r) => done(r.s.status)).length };
  const inView = rows.filter((r) => (view.endsWith("_delivered") ? done(r.s.status) : !done(r.s.status)));
  const filtered = sp.status ? inView.filter((r) => r.c.status === sp.status) : inView;
  const counts = inView.reduce<Record<string, number>>((m, r) => ({ ...m, [r.c.status]: (m[r.c.status] ?? 0) + 1 }), {});
  const [aiOn, callCfg, callCredits, bolna, ownCall] = await Promise.all([aiCallingEnabled(ctx.org.id), ndrCallSettings(), ndrCallCredits(), bolnaAccount(), import("@/server/own-providers").then((m) => m.ownCalling(ctx.org.id))]);
  const [waOn, waCredits, waMode] = await Promise.all([ndrWhatsappOn(ctx.org.id), creditCost("ndr_confirmation"), whatsappMode()]);
  return (
    <>
      <HelpTip screen="ndr" />
      <nav className="bill-tabs" aria-label="Queue">
        {([["ndr", "NDR"], ["ndr_delivered", "NDR Delivered"], ["rto", "RTO"], ["rto_delivered", "RTO Delivered"]] as const).map(([v, label]) => (
          <Link key={v} href={`/portal/ndr/?tab=${v}`} className={view === v ? "on" : ""} aria-current={view === v ? "page" : undefined}>{label}{view.startsWith(v.slice(0, 3)) && <span className="tiny muted"> {v.endsWith("_delivered") ? tabCount.delivered : tabCount.all}</span>}</Link>
        ))}
      </nav>
      <div className="bill-sub">
        <div className="pills" style={{ margin: 0 }}>
          <Link className={!sp.status ? "pill on" : "pill"} href={`/portal/ndr/?tab=${view}`}>All {inView.length}</Link>
          {["open", "action_requested", "acknowledged", "closed"].map((s) => <Link key={s} className={sp.status === s ? "pill on" : "pill"} href={`/portal/ndr/?tab=${view}&status=${s}`}>{s.replace("_", " ")} {counts[s] ?? 0}</Link>)}
        </div>
        <p className="small muted" style={{ margin: 0 }}>Failed deliveries and RTO — act before the courier deadline.</p>
      </div>
      {filtered.length === 0 ? <div className="card empty"><p className="muted">Nothing in this queue.</p></div> : (
        <div className="card p0 tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Order / AWB</th><th>Courier</th><th>Reason</th><th>Attempt</th><th>Deadline</th><th>Status</th><th>Buyer (AI call / WhatsApp)</th><th>Action</th></tr></thead>
            <tbody>
              {filtered.map(({ c, s, o }) => (
                <tr key={c.id}>
                  <td><OrderIdLink value={o.orderNumber} href={portalOrderHref(o.id)} /><div className="tiny id-row"><AwbLink value={s.awb} href={portalTrackHref(s.awb)} />{s.awb && <CopyBtn value={s.awb} label="AWB" />}</div></td>
                  <td>{carrierLogo(s.carrierCode) ? <img className="clogo-sm" src={carrierLogo(s.carrierCode)!} alt={s.carrierName} /> : s.carrierName}</td>
                  <td className="small">{c.reason ?? "—"}</td>
                  <td>{c.attempt}</td>
                  <td className="small">{c.deadlineAt ? c.deadlineAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</td>
                  <td><StatusChip status={s.status} /><div className="tiny muted">{c.status.replace("_", " ")}{c.requestedAction ? ` · ${c.requestedAction.replace("_", " ")}` : ""}</div></td>
                  <td className="small">{(() => { const pl = (c.requestPayload ?? {}) as CasePayload; const a = pl.aiCall; return a ? <><b>{a.state === "completed" && a.outcome ? OUTCOME[a.outcome] : CALL_TEXT[a.state]}</b>{a.preferredDate && <div className="tiny muted">Preferred: {a.preferredDate}</div>}{a.note && a.state !== "completed" && <div className="tiny muted">{a.note}</div>}{(a.credits ?? 0) > 0 && a.state === "completed" && <div className="tiny muted">{a.credits} credits</div>}</> : !pl.whatsapp && pl.source !== "whatsapp" ? <span className="tiny muted">—</span> : null; })()}
                    {(() => { const pl = (c.requestPayload ?? {}) as CasePayload; const w = pl.whatsapp; return pl.source === "whatsapp" && c.requestedAction
                      ? <div><b>Buyer chose on WhatsApp: {c.requestedAction === "rto" ? "Return the order" : "Deliver again"}</b></div>
                      : w ? <div className="tiny">{WA_TEXT[w.state]}{w.note && w.state !== "sent" && <span className="muted"> — {w.note}</span>}</div> : null; })()}</td>
                  <td>{(() => {
                    const pl = (c.requestPayload ?? {}) as CasePayload, m = pl.mailId ? mails.get(pl.mailId) : undefined;
                    if (tab !== "ndr") return <span className="tiny muted">—</span>;
                    if (c.status === "open") return over(s.status) ? <span className="tiny muted">—</span> : <NdrActions caseId={c.id} />;
                    if (!c.requestedAction) return <span className="tiny muted">—</span>;
                    const sentAt = m?.status === "sent" && m.sentAt ? m.sentAt : pl.pushedAt;
                    return <div className="tiny" style={{ display: "grid", gap: 2 }}>
                      <span>✓ {c.requestedAction === "rto" ? "Return" : c.requestedAction === "reattempt" ? "Re-attempt" : "New address"} requested{pl.requestedAt ? ` · ${when(pl.requestedAt)}` : ""}</span>
                      {sentAt ? <span>✓ Sent to the courier · {when(sentAt)}</span> : <span className="muted">Going to the courier…</span>}
                      {m?.repliedAt && m.sentAt && m.repliedAt > m.sentAt ? <span>✓ Courier replied{m.ticketId ? <> · <Link className="link" href={`/portal/support/${m.ticketId}/`}>Read</Link></> : null}</span> : null}
                      {newest.has(c.id) && canAskAgain(c, s.status) ? <><span className="muted">Still not delivered? Ask again:</span><NdrActions caseId={c.id} /></> : null}
                    </div>;
                  })()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="b" style={{ fontSize: 16, margin: "20px 0 8px" }}>Buyer automation</h2>
      <NdrAiCalling enabled={aiOn} priceRupees={callCfg.pricePaise / 100} credits={callCredits} balance={ctx.credits} live={!!bolna || !!ownCall} own={!!ownCall} />
      <NdrWhatsapp enabled={waOn} credits={waCredits} balance={ctx.credits} live={waMode === "live"} />
    </>
  );
}
