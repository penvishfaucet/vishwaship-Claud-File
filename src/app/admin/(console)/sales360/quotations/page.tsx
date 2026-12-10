import Link from "next/link";
import { QuoteActions, QuoteRules } from "@/components/sales360/S360Phase4";
import { customerLinkPath } from "@/server/customer-rate-links";
import { pageActor } from "@/server/sales360/actor";
import { canDecide, listQuotations, quoteSettings, shareText } from "@/server/sales360/quotes";
import { windowOpen } from "@/server/crm/whatsapp";
import { istShort, waLink } from "@/lib/crm";
import { LOST_REASONS, leadRef } from "@/lib/sales360";
import { PLANS, QUOTE_STATUSES, pctText, pts, quoteStatus } from "@/lib/sales360-quote";

export const dynamic = "force-dynamic";

/** Sales360 → Quotations: every customised-rate quotation, its approval and what the client said. */
export default async function Quotations({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const a = await pageActor();
  const sp = await searchParams;
  const status = QUOTE_STATUSES.some((s) => s.key === sp.status) ? sp.status : undefined;
  const [rows, s] = await Promise.all([listQuotations(a, { status: status === "ready" ? "draft" : status }), quoteSettings()]);
  const all = status ? await listQuotations(a) : rows;
  const count = (k: string) => all.filter((r) => r.q.status === k).length;
  const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const tabs = [{ key: undefined, label: "All" }, { key: "pending_approval", label: "Waiting approval" }, { key: "ready", label: "Ready to send" }, { key: "sent", label: "Sent" }, { key: "accepted", label: "Accepted" }, { key: "lost", label: "Rejected" }, { key: "expired", label: "Expired" }];
  const statusKey = (k: string) => (k === "draft" ? "ready" : k === "lost" ? "rejected" : k);
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Quotations</h2><p className="s3-sub">Customised rate pages (with PDF and calculator) per lead · make one from the lead workspace</p></div>
      </div>
      <nav className="s3-chips" aria-label="Quotation status" style={{ marginBottom: 10 }}>
        {tabs.map((t) => {
          const n = t.key ? count(t.key === "ready" ? "draft" : t.key) : all.length;
          return <Link key={t.label} className={`s3-chip ${status === t.key ? "on" : ""}`} href={t.key ? `/admin/sales360/quotations/?status=${t.key}` : "/admin/sales360/quotations/"}>{t.label}{n ? ` (${n})` : ""}</Link>;
        })}
      </nav>
      <section className="s3-card">
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>Quotation</th><th>Lead</th><th>Rates</th><th>Status</th><th>Valid until</th><th>Actions</th></tr></thead>
            <tbody>{await Promise.all(rows.map(async (r) => {
              const st = quoteStatus(statusKey(r.q.status));
              const url = r.q.linkId ? `${base}${customerLinkPath(r.q.linkId)}` : null;
              const text = r.q.linkId ? await shareText(r.q, r.leadName) : "";
              return (
                <tr key={r.q.id}>
                  <td><b>{r.q.number}</b><div className="s3-muted">{istShort(r.q.createdAt)} · {r.by}</div></td>
                  <td><Link className="link" href={`/admin/sales360/lead/${r.q.leadId}/`}>{leadRef(r.leadNo)} {r.company ?? r.leadName}</Link>{r.ownerName ? <div className="s3-muted">{r.ownerName}</div> : null}</td>
                  <td>{PLANS.find((p) => p.key === r.q.plan)?.label ?? r.q.plan} · PIN {r.q.origin}<div className="s3-muted">{(r.q.adjBps ?? 0) < 0 ? `${pts(-(r.q.adjBps ?? 0))} discount` : (r.q.adjBps ?? 0) > 0 ? `+${pts(r.q.adjBps ?? 0)}` : "Standard rates"}</div></td>
                  <td><span className={`s3-pill ${st.tone}`}>{st.label}</span>{r.q.decisionNote ? <div className="s3-muted">{r.q.decisionNote}</div> : null}</td>
                  <td>{r.q.validUntil ?? "—"}</td>
                  <td><QuoteActions id={r.q.id} status={r.q.status} url={url} waText={text} waHref={r.mobile && text ? waLink(r.mobile, text) : null}
                    windowOpen={windowOpen(r.lastWaInAt)} canDecide={canDecide(a)} canWork={a.s360 !== "finance"} lostReasons={LOST_REASONS.map((x) => ({ key: x.key, label: x.label }))} /></td>
                </tr>
              );
            }))}{!rows.length && <tr><td colSpan={6} className="s3-muted">No quotations here yet. Open a lead → “Make quotation”.</td></tr>}</tbody>
          </table>
        </div>
      </section>
      <section className="s3-card" aria-label="Profit guard">
        <h2>Profit guard</h2>
        <p className="s3-muted" style={{ marginTop: -4 }}>Executives may give up to {pts(s.execMaxBps)} discount and sales managers up to {pts(s.mgrMaxBps)}; more waits for the owner&apos;s approval. No quotation can take any courier below a {pctText(s.floorBps)} margin over cost — not even the owner&apos;s. Quotations are valid for {s.validDays} days; when they expire the rate page stops working.</p>
        {a.s360 === "owner" && <QuoteRules s={s} />}
      </section>
    </>
  );
}
