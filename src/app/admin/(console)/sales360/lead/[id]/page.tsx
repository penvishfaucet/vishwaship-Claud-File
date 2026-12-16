import Link from "next/link";
import { notFound } from "next/navigation";
import { LeadExtras } from "@/components/crm-app/Lead";
import { nextWork } from "@/server/crm-app/lead";
import { LeadPage } from "@/components/crm2/LeadPage";
import { crm2Settings } from "@/server/crm2/settings";
import { AssignBox, ProfileForm, Workspace } from "@/components/sales360/S360Client";
import { CrmWhatsAppComposer } from "@/components/admin/CrmWhatsApp";
import { SalesAiCard } from "@/components/sales360/SalesAiCard";
import { PlanPanel, type PlanRow } from "@/components/sales360/S360Work";
import { cadencePlan, fillMessage, inCadence } from "@/lib/sales360-cadence";
import { draftView, latestDraft, salesAiSettings } from "@/server/sales-ai/agent";
import { QuoteActions, QuoteForm, ScheduleForm } from "@/components/sales360/S360Phase4";
import { customerLinkPath } from "@/server/customer-rate-links";
import { windowOpen } from "@/server/crm/whatsapp";
import { listQuotations, quoteSettings, shareText } from "@/server/sales360/quotes";
import { milestones } from "@/server/sales360/conversion";
import { EVENT_KINDS, PLANS, pctText, pts, quoteStatus } from "@/lib/sales360-quote";
import { quickMessages } from "@/server/crm/leads";
import { openableOrgs } from "@/server/sales360/access";
import { pageActor } from "@/server/sales360/actor";
import { S360Error, cadenceSettings, isMgr, leadForView, namesOf, nextLeadId, salesPeople, timeline } from "@/server/sales360/core";
import { initials, links, ordersText, toneOf } from "@/server/sales360/view";
import { platformLabel } from "@/lib/sales360-meta";
import { ACTIVITY_LABEL, SOURCE_LABEL, istShort, messageKeyFor, waLink } from "@/lib/crm";
import {
  CLOSE_REASONS, COD_NEEDS, FOLLOW_UP_PRESETS, LOST_REASONS, QUALITIES, SEGMENTS, STAGES, WON_STAGES, leadRef, lostReasonLabel, qualityLabel,
  requirementText, stageLabel, type ScoreReason, type Stage,
  OPEN_STAGES,
} from "@/lib/sales360";
import { callLine } from "@/lib/sales360-calls";
import { BUSINESS_TYPES, SELL_CHANNELS, businessLabel, channelLabel, shipLabel } from "@/lib/sales360-class";

export const dynamic = "force-dynamic";

/** Sales360 → one-click lead workspace: everything an executive needs on one screen (design p.6–7). */
export default async function LeadWorkspace({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ work?: string; skip?: string; from?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const a = await pageActor();
  const { lead: l, canWork } = await leadForView(a, id).catch((e) => { if (e instanceof S360Error) notFound(); throw e; });
  const mgr = isMgr(a);
  const flowSet = await crm2Settings();
  const [{ acts, assigns }, msgs, people, nextId] = await Promise.all([timeline(l.id), quickMessages(), mgr ? salesPeople() : Promise.resolve([]), nextLeadId(a, l.id)]);
  // Start My Work: replies, overdue, callbacks, hot, new … one lead after the other; a skipped lead waits until the next start
  const skip = sp.work ? [...new Set([...(sp.skip ?? "").split(",").filter((x) => /^[\w-]{1,60}$/.test(x)), l.id])].slice(-60) : [];
  const nw = sp.work ? await nextWork(a, skip) : null;
  const names = await namesOf([l.assignedTo, ...acts.map((x) => x.byUserId), ...assigns.flatMap((x) => [x.toUserId, x.fromUserId, x.byUserId])]);
  const firstKey = messageKeyFor(l);
  const lk = links(l, msgs.find((m) => m.key === firstKey)?.text ?? msgs[0]?.text ?? "");
  const reasons = (l.scoreReasons as ScoreReason[]) ?? [];
  const lastTalk = acts.find((x) => ["call", "note", "whatsapp", "wa_in", "form"].includes(x.kind) && x.body);
  const answers = (l.answers as Array<{ q: string; a: string }>) ?? [];
  const fact = (k: string, v: React.ReactNode) => <div><dt>{k}</dt><dd>{v || "—"}</dd></div>;
  const [qs, qset] = await Promise.all([listQuotations(a, { leadId: l.id }), quoteSettings()]);
  const myLimit = a.s360 === "owner" ? null : a.s360 === "manager" ? qset.mgrMaxBps : qset.execMaxBps;
  const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const canCustomer = !!l.orgId && (await openableOrgs(a, [l.orgId])).has(l.orgId);
  const steps = ["interested", "recharge_pending", "converted"].includes(l.stage) || l.orgId ? await milestones(l) : null;
  const [aiSet, aiDraft] = await Promise.all([salesAiSettings(), latestDraft(l.id).then(draftView)]);
  const qrows = await Promise.all(qs.map(async (r) => ({ r, text: r.q.linkId ? await shareText(r.q, l.name) : "" })));
  // contact plan: 5 messages + 5 calls in order, with each call's outcome and what was discussed
  const plan = await cadenceSettings();
  const ownerName = l.assignedTo ? names.get(l.assignedTo) ?? a.name : a.name;
  const calls = acts.filter((x) => x.kind === "call").reverse();
  const sentMsgs = acts.filter((x) => x.kind === "whatsapp" && (x.meta as { step?: number } | null)?.step);
  const planRows: PlanRow[] | null = l.cadenceStartAt ? cadencePlan(plan, { msgs: l.waSteps, calls: l.callAttempts }, l.cadenceStartAt).map((r) => {
    const call = r.kind === "call" ? calls[r.n - 1] : undefined;
    const sm = r.kind === "msg" ? sentMsgs.find((x) => (x.meta as { step?: number }).step === r.n) : undefined;
    return { kind: r.kind, n: r.n, due: istShort(r.dueAt), done: r.done, dueNow: r.due && inCadence(l.stage), next: inCadence(l.stage) && l.cadenceNext === `${r.kind}:${r.n}`,
      detail: call ? `${istShort(call.createdAt)}${call.byUserId ? ` · ${names.get(call.byUserId) ?? ""}` : ""} — ${(call.body ?? "").replace(/^Call \d+(\/5)?: /, "")}` : sm ? `Sent ${istShort(sm.createdAt)}${sm.byUserId ? ` · ${names.get(sm.byUserId) ?? ""}` : ""}` : "",
      text: r.kind === "msg" ? fillMessage(plan.messages[r.n - 1].text, l.name, ownerName) : "" };
  }) : null;
  return (
    <>
      <div className="s3-top">
        <div>
          <h2 style={{ margin: 0 }}>Lead {leadRef(l.leadNo)}</h2>
          <p className="s3-sub">{SOURCE_LABEL[l.source] ?? l.source}{l.metaPlatform ? ` (${platformLabel(l.metaPlatform)})` : ""}{l.metaFormName ? ` · form “${l.metaFormName}”` : ""}{l.campaign ? ` · ${l.campaign}` : ""}{l.metaAdsetName ? ` · ${l.metaAdsetName}` : ""}{l.adName ? ` · ${l.adName}` : ""} · received {istShort(l.createdAt)} IST</p>
          {l.slaEscalatedAt && <p className="s3-muted" style={{ color: "#b91c1c", margin: "2px 0 0" }}>First response time was missed (escalated {istShort(l.slaEscalatedAt)})</p>}
        </div>
        {sp.from === "work" ? <Link className="s3-btn pri" href="/admin/sales360/work/">‹ Back to work</Link> : nw ? (nw.leadId ? <Link className="s3-btn pri" href={`/admin/sales360/lead/${nw.leadId}/?work=1&skip=${skip.join(",")}`}>Next task: {nw.reason} ›</Link> : <Link className="s3-btn" href="/admin/sales360/tasks/">All caught up ✓ · My tasks</Link>) : nextId ? <Link className="s3-btn pri" href={`/admin/sales360/lead/${nextId}/`}>Next lead ›</Link> : <Link className="s3-btn" href="/admin/sales360/tasks/">My tasks</Link>}
      </div>
      <div className="s3-grid ws c2-lead">
        <div>
          <section className="s3-card" aria-label="Lead details">
            <div className="row" style={{ gap: 10, alignItems: "center", marginBottom: 10 }}>
              <span className="s3-av" style={{ width: 44, height: 44 }}>{initials(l.name)}</span>
              <div><h3 style={{ margin: 0, fontSize: 18 }}>{l.name}</h3><div className="s3-muted">{l.company ?? ""}</div></div>
            </div>
            <p className="row wrap" style={{ gap: 6, margin: "0 0 12px" }}>
              <span className={`s3-pill ${toneOf(l.quality)}`}>{qualityLabel(l.quality)}</span>
              <span className={`s3-pill ${l.stage === "closed" ? "red" : WON_STAGES.includes(l.stage as Stage) ? "green" : "blue"}`}>{stageLabel(l.stage)}{l.stage === "closed" && l.lostReason ? ` · ${lostReasonLabel(l.lostReason)}` : ""}</span>
              <span className={`s3-score ${l.score >= 60 ? "hi" : l.score >= 30 ? "mid" : ""}`} title="Lead score">{l.score}</span>
            </p>
            {canCustomer && <Link className="s3w-cust" style={{ margin: "0 0 12px" }} href={`/admin/sales360/customer/${l.orgId}/`}>👤 Open customer profile</Link>}
            <dl className="s3-facts">
              {fact("Mobile", l.mobile ? <a href={lk.tel}>{l.mobile}</a> : null)}
              {fact("Email", l.email)}
              {fact("Business type", businessLabel(l.businessType) || "Not specified")}
              {fact("Sells on", channelLabel(l.sellChannel) || l.salesChannel)}
              {fact("Shipping type", shipLabel(l.segment || "none"))}
              {l.convertedAt ? fact("Converted", `${istShort(l.convertedAt)}${l.firstRechargePaise ? ` · first recharge ₹${(l.firstRechargePaise / 100).toLocaleString("en-IN")}` : ""}`) : null}
              {fact("City", l.city)}
              {fact("Daily orders", l.dailyOrders?.toLocaleString("en-IN"))}
              {fact("Monthly orders", ordersText(l))}
              {fact("Requirement", requirementText(l))}
              {fact("Ships", l.interest)}
              {fact("Assigned to", l.assignedTo ? names.get(l.assignedTo) : <b style={{ color: "#b91c1c" }}>Unassigned</b>)}
              {fact("Next follow-up", l.nextFollowUpAt ? `${istShort(l.nextFollowUpAt)}${l.nextFollowUpAt < new Date() ? " (overdue)" : ""}` : null)}
              {(OPEN_STAGES as string[]).includes(l.stage) ? fact("Call list", callLine(l)) : null}
              {fact("Calls", `${l.callAttempts}${l.cadenceStartAt ? "/5" : ""}${l.lastCallAt ? ` · last ${istShort(l.lastCallAt)}` : ""}`)}
              {l.cadenceStartAt ? fact("Messages (plan)", `${Math.min(5, l.waSteps)}/5`) : null}
              {fact("First response", l.firstContactAt ? istShort(l.firstContactAt) : l.slaDueAt ? `due ${istShort(l.slaDueAt)}${l.slaDueAt < new Date() ? " — overdue" : ""}` : null)}
            </dl>
            {reasons.length > 0 && (
              <details style={{ marginTop: 10 }}><summary className="s3-muted">Why score {l.score}?</summary>
                <ul className="s3-muted" style={{ margin: "6px 0 0", paddingLeft: 18 }}>{reasons.map((r, i) => <li key={i}>{r.label}: {r.points > 0 ? "+" : ""}{r.points}</li>)}</ul>
              </details>
            )}
            {mgr && <div style={{ marginTop: 12 }}><div className="s3-muted" style={{ marginBottom: 4 }}>Owner</div><AssignBox id={l.id} owner={l.assignedTo ?? ""} people={people.map((p) => ({ key: p.id, label: `${p.name} (${p.openLeads} open)` }))} /></div>}
          </section>
          {canWork && <details className="s3-card" id="profile"><summary><b>Edit details / correct business &amp; shipping type</b></summary>
            <div style={{ marginTop: 10 }}>
              <ProfileForm id={l.id} segments={SEGMENTS.map((s) => ({ key: s.key, label: s.label }))} cods={COD_NEEDS.map((s) => ({ key: s.key, label: s.label }))}
                businesses={BUSINESS_TYPES} channels={SELL_CHANNELS}
                v={{ businessType: l.businessType ?? "", sellChannel: l.sellChannel ?? "", name: l.name, company: l.company ?? "", mobile: l.mobile ?? "", email: l.email ?? "", city: l.city ?? "", salesChannel: l.salesChannel ?? "", monthlyOrders: l.monthlyShipments?.toString() ?? "", dailyOrders: l.dailyOrders?.toString() ?? "", segment: l.segment ?? "", codNeed: l.codNeed ?? "", interest: l.interest ?? "", volume: l.volume ?? "" }} />
            </div>
          </details>}
          {answers.length > 0 && (
            <section className="s3-card"><h3>Form answers</h3>
              <dl className="s3-facts" style={{ gridTemplateColumns: "1fr" }}>{answers.map((x, i) => <div key={i}><dt>{x.q}</dt><dd>{x.a}</dd></div>)}</dl>
            </section>
          )}
        </div>
        <div>
          {a.s360 !== "finance" && <LeadPage id={l.id} userId={a.userId} canWork={canWork} tools={{ name: l.name, mgr, closed: l.stage === "closed", customer: l.stage === "converted", hasOrg: !!l.orgId, review: !!l.reviewAt && !l.orgId, held: (l.lifeHold as { reason?: string } | null)?.reason ?? null, life: l.life, hasFollowUp: !!l.nextFollowUpAt, labels: flowSet.labels }} />}
          <Workspace id={l.id} canWork={canWork} nextHref={null}
            qualities={QUALITIES.map((q) => ({ key: q.key, label: q.label, tone: q.tone }))} quality={l.quality}
            stages={STAGES.map((s) => ({ key: s.key, label: s.label }))} stage={l.stage} stageSystem={l.stage === "converted" && !mgr}
            lostReasons={CLOSE_REASONS.map((r) => ({ key: r.key, label: r.label }))} presets={FOLLOW_UP_PRESETS.map((p) => ({ key: p.key, label: p.label }))} />
          {planRows && <PlanPanel id={l.id} wa={lk.wa} rows={planRows} msgs={Math.min(5, l.waSteps)} calls={Math.min(5, l.callAttempts)} canWork={canWork} />}
          {!l.assignedTo && mgr && l.stage !== "closed" && l.stage !== "converted" && <p className="s3-note">⚠ This lead has no salesman yet. Assign it first (Owner box on the left) — the contact plan (5 messages + 5 calls) starts then.</p>}
          {l.mobile && a.s360 !== "finance" && <SalesAiCard key={aiDraft?.id ?? "none"} leadId={l.id} draft={aiDraft} windowOpen={windowOpen(l.lastWaInAt)} canWork={canWork} mode={aiSet.mode} />}
          {a.s360 !== "finance" && <LeadExtras me={{ id: a.userId, name: a.name, role: a.s360 }} id={l.id} />}
          {lastTalk && (
            <section className="s3-card" aria-label="Last conversation">
              <h2>Last conversation</h2>
              <p className="s3-muted" style={{ marginTop: -6 }}>{istShort(lastTalk.createdAt)}{lastTalk.byUserId ? ` · ${names.get(lastTalk.byUserId) ?? ""}` : ""}</p>
              <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{lastTalk.body}</p>
            </section>
          )}
          {l.mobile && canWork && (
            <details className="s3-card" id="wa"><summary><b>WhatsApp with a ready message</b></summary>
              <div style={{ marginTop: 10 }}><CrmWhatsAppComposer id={l.id} mobile={l.mobile} name={l.name} b2b={/b2b|cargo/i.test(`${l.campaign ?? ""} ${l.segment ?? ""}`)} messages={msgs} firstKey={firstKey} /></div>
              <p className="s3-muted">Opens the chat in your own WhatsApp. To send from the business number and see replies, use the <Link className="link" href={`/admin/sales360/inbox/?tab=all&lead=${l.id}`}>WhatsApp inbox</Link>.</p>
            </details>
          )}
          {steps && (
            <section className="s3-card" aria-label="Conversion checklist">
              <h2>Conversion checklist</h2>
              <ol className="s3-steps">{steps.map((m) => (
                <li key={m.key} className={m.done ? "done" : ""}><span aria-hidden>{m.done ? "✓" : "•"}</span><b>{m.label}</b>{m.at ? <span className="s3-muted"> · {istShort(m.at)}</span> : null}{m.detail ? <span className="s3-muted"> · {m.detail}</span> : null}</li>
              ))}</ol>
              <p className="s3-muted" style={{ margin: "6px 0 0" }}>Read from the customer account, KYC, wallet and shipments. Converted = first verified recharge; the first shipment is tracked separately.</p>
            </section>
          )}
          {canWork && (
            <section className="s3-card" aria-label="Quotations">
              <h2>Quotations</h2>
              {qrows.map(({ r, text }) => {
                const st = quoteStatus(r.q.status === "draft" ? "ready" : r.q.status === "lost" ? "rejected" : r.q.status);
                return (
                  <div key={r.q.id} style={{ borderBottom: "1px solid var(--s3-line)", padding: "8px 0" }}>
                    <div className="row wrap" style={{ gap: 6, alignItems: "center" }}><b>{r.q.number}</b><span className={`s3-pill ${st.tone}`}>{st.label}</span>
                      <span className="s3-muted">{PLANS.find((p) => p.key === r.q.plan)?.label} · PIN {r.q.origin} · {(r.q.adjBps ?? 0) < 0 ? `${pts(-(r.q.adjBps ?? 0))} discount` : "standard rates"} · valid till {r.q.validUntil}</span></div>
                    <QuoteActions id={r.q.id} status={r.q.status} url={r.q.linkId ? `${base}${customerLinkPath(r.q.linkId)}` : null} waText={text} waHref={l.mobile && text ? waLink(l.mobile, text) : null}
                      windowOpen={windowOpen(l.lastWaInAt)} canDecide={a.s360 === "owner"} canWork lostReasons={LOST_REASONS.map((x) => ({ key: x.key, label: x.label }))} />
                  </div>
                );
              })}
              <details style={{ marginTop: 8 }} open={!qs.length}><summary><b>Make quotation</b></summary>
                <div style={{ marginTop: 8 }}><QuoteForm leadId={l.id} plans={PLANS.map((p) => ({ key: p.key, label: p.label }))}
                  limitText={`Default rates for this pickup PIN, with your discount. ${myLimit === null ? "As owner you can approve any discount" : `You can give up to ${pts(myLimit)} yourself; more goes to the owner for approval`}; no courier can go below a ${pctText(qset.floorBps)} margin. The client gets a private rate page with PDF and calculator.`} /></div>
              </details>
            </section>
          )}
          {a.s360 !== "finance" && (
            <details className="s3-card"><summary><b>Schedule a call / meeting</b></summary>
              <div style={{ marginTop: 8 }}><ScheduleForm leadId={l.id} kinds={EVENT_KINDS.map((k) => ({ key: k.key, label: k.label }))} me={a.userId}
                people={mgr ? people.map((p) => ({ key: p.id, label: p.id === a.userId ? `${p.name} (me)` : p.name })) : undefined} /></div>
            </details>
          )}
          <section className="s3-card" id="timeline" aria-label="Activity timeline">
            <h2>Activity timeline</h2>
            <ul className="s3-tl">
              {acts.map((x) => (
                <li key={x.id}>
                  <time dateTime={x.createdAt.toISOString()}>{istShort(x.createdAt)}</time>
                  <div><span className="k">{ACTIVITY_LABEL[x.kind] ?? x.kind}</span>{x.byUserId ? <span className="s3-muted"> · {names.get(x.byUserId) ?? ""}</span> : null}{x.source === "verified" ? <span className="s3-pill green" style={{ marginLeft: 6 }}>Verified</span> : x.source === "manual" && ["call", "whatsapp"].includes(x.kind) ? <span className="s3-pill orange" style={{ marginLeft: 6 }}>Staff reported</span> : null}<div style={{ whiteSpace: "pre-wrap" }}>{x.body ?? ""}</div></div>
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
