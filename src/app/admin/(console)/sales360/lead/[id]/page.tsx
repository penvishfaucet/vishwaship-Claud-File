import Link from "next/link";
import { notFound } from "next/navigation";
import { AssignBox, ProfileForm, Workspace } from "@/components/sales360/S360Client";
import { CrmWhatsAppComposer } from "@/components/admin/CrmWhatsApp";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { S360Error, isMgr, leadFor, namesOf, nextLeadId, salesPeople, timeline } from "@/server/sales360/core";
import { initials, links, ordersText, toneOf } from "@/server/sales360/view";
import { platformLabel } from "@/lib/sales360-meta";
import { ACTIVITY_LABEL, SOURCE_LABEL, istShort, messageKeyFor } from "@/lib/crm";
import {
  COD_NEEDS, FOLLOW_UP_PRESETS, LOST_REASONS, QUALITIES, S360_OUTCOMES, SEGMENTS, STAGES, SYSTEM_STAGES, WON_STAGES, leadRef, lostReasonLabel, qualityLabel,
  requirementText, stageLabel, type ScoreReason, type Stage,
} from "@/lib/sales360";

export const dynamic = "force-dynamic";

/** Sales360 → one-click lead workspace: everything an executive needs on one screen (design p.6–7). */
export default async function LeadWorkspace({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await pageActor();
  const l = await leadFor(a, id).catch((e) => { if (e instanceof S360Error) notFound(); throw e; });
  const mgr = isMgr(a);
  const [{ acts, assigns }, msgs, people, nextId] = await Promise.all([timeline(l.id), quickMessages(), mgr ? salesPeople() : Promise.resolve([]), nextLeadId(a, l.id)]);
  const names = await namesOf([l.assignedTo, ...acts.map((x) => x.byUserId), ...assigns.flatMap((x) => [x.toUserId, x.fromUserId, x.byUserId])]);
  const firstKey = messageKeyFor(l);
  const lk = links(l, msgs.find((m) => m.key === firstKey)?.text ?? msgs[0]?.text ?? "");
  const reasons = (l.scoreReasons as ScoreReason[]) ?? [];
  const lastTalk = acts.find((x) => ["call", "note", "whatsapp", "wa_in", "form"].includes(x.kind) && x.body);
  const answers = (l.answers as Array<{ q: string; a: string }>) ?? [];
  const fact = (k: string, v: React.ReactNode) => <div><dt>{k}</dt><dd>{v || "—"}</dd></div>;
  return (
    <>
      <div className="s3-top">
        <div>
          <h2 style={{ margin: 0 }}>Lead {leadRef(l.leadNo)}</h2>
          <p className="s3-sub">{SOURCE_LABEL[l.source] ?? l.source}{l.metaPlatform ? ` (${platformLabel(l.metaPlatform)})` : ""}{l.metaFormName ? ` · form “${l.metaFormName}”` : ""}{l.campaign ? ` · ${l.campaign}` : ""}{l.metaAdsetName ? ` · ${l.metaAdsetName}` : ""}{l.adName ? ` · ${l.adName}` : ""} · received {istShort(l.createdAt)} IST</p>
          {l.slaEscalatedAt && <p className="s3-muted" style={{ color: "#b91c1c", margin: "2px 0 0" }}>First response time was missed (escalated {istShort(l.slaEscalatedAt)})</p>}
        </div>
        {nextId ? <Link className="s3-btn pri" href={`/admin/sales360/lead/${nextId}/`}>Next lead ›</Link> : <Link className="s3-btn" href="/admin/sales360/tasks/">My tasks</Link>}
      </div>
      <div className="s3-grid ws">
        <div>
          <section className="s3-card" aria-label="Lead details">
            <div className="row" style={{ gap: 10, alignItems: "center", marginBottom: 10 }}>
              <span className="s3-av" style={{ width: 44, height: 44 }}>{initials(l.name)}</span>
              <div><h3 style={{ margin: 0, fontSize: 18 }}>{l.name}</h3><div className="s3-muted">{l.company ?? ""}</div></div>
            </div>
            <p className="row wrap" style={{ gap: 6, margin: "0 0 12px" }}>
              <span className={`s3-pill ${toneOf(l.quality)}`}>{qualityLabel(l.quality)}</span>
              <span className={`s3-pill ${l.stage === "lost" ? "red" : WON_STAGES.includes(l.stage as Stage) ? "green" : "blue"}`}>{stageLabel(l.stage)}{l.stage === "lost" && l.lostReason ? ` · ${lostReasonLabel(l.lostReason)}` : ""}</span>
              <span className={`s3-score ${l.score >= 60 ? "hi" : l.score >= 30 ? "mid" : ""}`} title="Lead score">{l.score}</span>
            </p>
            <dl className="s3-facts">
              {fact("Mobile", l.mobile ? <a href={lk.tel}>{l.mobile}</a> : null)}
              {fact("Email", l.email)}
              {fact("Sales channel", l.salesChannel)}
              {fact("City", l.city)}
              {fact("Daily orders", l.dailyOrders?.toLocaleString("en-IN"))}
              {fact("Monthly orders", ordersText(l))}
              {fact("Requirement", requirementText(l))}
              {fact("Ships", l.interest)}
              {fact("Assigned to", l.assignedTo ? names.get(l.assignedTo) : "Unassigned")}
              {fact("Next follow-up", l.nextFollowUpAt ? `${istShort(l.nextFollowUpAt)}${l.nextFollowUpAt < new Date() ? " (overdue)" : ""}` : null)}
              {fact("Calls", `${l.callAttempts}${l.lastCallAt ? ` · last ${istShort(l.lastCallAt)}` : ""}`)}
              {fact("First response", l.firstContactAt ? istShort(l.firstContactAt) : l.slaDueAt ? `due ${istShort(l.slaDueAt)}${l.slaDueAt < new Date() ? " — overdue" : ""}` : null)}
            </dl>
            {reasons.length > 0 && (
              <details style={{ marginTop: 10 }}><summary className="s3-muted">Why score {l.score}?</summary>
                <ul className="s3-muted" style={{ margin: "6px 0 0", paddingLeft: 18 }}>{reasons.map((r, i) => <li key={i}>{r.label}: {r.points > 0 ? "+" : ""}{r.points}</li>)}</ul>
              </details>
            )}
            {mgr && <div style={{ marginTop: 12 }}><div className="s3-muted" style={{ marginBottom: 4 }}>Owner</div><AssignBox id={l.id} owner={l.assignedTo ?? ""} people={people.map((p) => ({ key: p.id, label: `${p.name} (${p.openLeads} open)` }))} /></div>}
          </section>
          <details className="s3-card"><summary><b>Edit details</b></summary>
            <div style={{ marginTop: 10 }}>
              <ProfileForm id={l.id} segments={SEGMENTS.map((s) => ({ key: s.key, label: s.label }))} cods={COD_NEEDS.map((s) => ({ key: s.key, label: s.label }))}
                v={{ name: l.name, company: l.company ?? "", mobile: l.mobile ?? "", email: l.email ?? "", city: l.city ?? "", salesChannel: l.salesChannel ?? "", monthlyOrders: l.monthlyShipments?.toString() ?? "", dailyOrders: l.dailyOrders?.toString() ?? "", segment: l.segment ?? "", codNeed: l.codNeed ?? "", interest: l.interest ?? "", volume: l.volume ?? "" }} />
            </div>
          </details>
          {answers.length > 0 && (
            <section className="s3-card"><h3>Form answers</h3>
              <dl className="s3-facts" style={{ gridTemplateColumns: "1fr" }}>{answers.map((x, i) => <div key={i}><dt>{x.q}</dt><dd>{x.a}</dd></div>)}</dl>
            </section>
          )}
        </div>
        <div>
          <Workspace id={l.id} name={l.name} tel={lk.tel} wa={lk.wa} canWork={a.s360 !== "finance"} nextHref={null}
            outcomes={S360_OUTCOMES.map((o) => ({ key: o.key, label: o.label }))} qualities={QUALITIES.map((q) => ({ key: q.key, label: q.label, tone: q.tone }))} quality={l.quality}
            stages={STAGES.filter((s) => !SYSTEM_STAGES.includes(s.key)).map((s) => ({ key: s.key, label: s.label }))} stage={l.stage} stageSystem={SYSTEM_STAGES.includes(l.stage as Stage)}
            lostReasons={LOST_REASONS.map((r) => ({ key: r.key, label: r.label }))} presets={FOLLOW_UP_PRESETS.map((p) => ({ key: p.key, label: p.label }))} />
          {lastTalk && (
            <section className="s3-card" aria-label="Last conversation">
              <h2>Last conversation</h2>
              <p className="s3-muted" style={{ marginTop: -6 }}>{istShort(lastTalk.createdAt)}{lastTalk.byUserId ? ` · ${names.get(lastTalk.byUserId) ?? ""}` : ""}</p>
              <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{lastTalk.body}</p>
            </section>
          )}
          {l.mobile && (
            <details className="s3-card"><summary><b>WhatsApp with a ready message</b></summary>
              <div style={{ marginTop: 10 }}><CrmWhatsAppComposer id={l.id} mobile={l.mobile} name={l.name} b2b={/b2b|cargo/i.test(`${l.campaign ?? ""} ${l.segment ?? ""}`)} messages={msgs} firstKey={firstKey} /></div>
              <p className="s3-muted">Opens the chat in your own WhatsApp. To send from the business number and see replies, use the <Link className="link" href={`/admin/sales360/inbox/?tab=all&lead=${l.id}`}>WhatsApp inbox</Link>.</p>
            </details>
          )}
          <section className="s3-card" aria-label="Activity timeline">
            <h2>Activity timeline</h2>
            <ul className="s3-tl">
              {acts.map((x) => (
                <li key={x.id}>
                  <time dateTime={x.createdAt.toISOString()}>{istShort(x.createdAt)}</time>
                  <div><span className="k">{ACTIVITY_LABEL[x.kind] ?? x.kind}</span>{x.byUserId ? <span className="s3-muted"> · {names.get(x.byUserId) ?? ""}</span> : null}<div style={{ whiteSpace: "pre-wrap" }}>{x.body ?? ""}</div></div>
                </li>
              ))}
            </ul>
            {assigns.length > 0 && (
              <details style={{ marginTop: 10 }}><summary className="s3-muted">Assignment history ({assigns.length})</summary>
                <ul className="s3-tl">{assigns.map((x) => (
                  <li key={x.id}><time>{istShort(x.createdAt)}</time><div>{x.fromUserId ? names.get(x.fromUserId) ?? "—" : "Nobody"} → <b>{x.toUserId ? names.get(x.toUserId) ?? "—" : "Unassigned"}</b> · {x.mode.replace("_", " ")}{x.byUserId ? ` by ${names.get(x.byUserId) ?? ""}` : " (automatic)"}{x.reason ? ` — ${x.reason}` : ""}</div></li>
                ))}</ul>
              </details>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
