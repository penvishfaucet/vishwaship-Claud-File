import Link from "next/link";
import { redirect } from "next/navigation";
import { Back, Field, Flash, Head, Next, Sim, Status, Tabs, dDate, dINR } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { budgetRequestAction, campaignCreateAction, campaignStatusAction, creativeFileOpenAction, creativeSubmitAction, leadAddAction, leadHandoffAction, leadSimulateAction, spendRecordAction } from "@/server/team/dept-actions";
import { DEP, deptPeople, deptSettings } from "@/server/team/dept/core";
import { CAMPAIGN_STATUSES, CHANNELS, intakeQueue, listCampaigns, marketingKpis } from "@/server/team/dept/marketing";
import { requireTeam } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";
import { getDb, schema } from "@/server/db/client";
import { istAt, istDay } from "@/server/team/work/core";

const CS: Record<string, string> = { planned: "Planned", live: "Live", paused: "Paused", done: "Finished", cancelled: "Cancelled" };
const tone = (s: string) => (s === "live" ? "active" : s === "planned" ? "pending" : s === "paused" ? "on_hold" : "closed");
const AP: Record<string, string> = { pending: "Waiting for approval", approved: "Approved", rejected: "Not approved", changes_requested: "Changes asked" };

export default async function MarketingWorkspace({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; tab?: string; c?: string; status?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("campaign", "view");
  const MKT = { departmentId: DEP.marketing };
  if (!can(ctx, "campaign", "view", MKT)) redirect("/team/denied/?need=campaign:view");
  const tab = sp.c ? "campaigns" : sp.tab ?? "campaigns";
  const mayEdit = can(ctx, "campaign", "edit", MKT), mayCreate = can(ctx, "campaign", "create", MKT);
  const campaigns = await listCampaigns(ctx, { status: sp.status });
  const one = sp.c ? campaigns.find((c) => c.id === sp.c) ?? (await listCampaigns(ctx)).find((c) => c.id === sp.c) : null;
  const today = istDay(new Date());
  const mock = (await deliveryMode()) !== "live";
  const s = await deptSettings();

  if (one) {
    const back = `/team/marketing/?c=${one.id}`;
    return (<>
      <Head title={one.name} sub={`${CHANNELS.find((c) => c.key === one.channel)?.label ?? one.channel} · ${dDate(istAt(one.startDay))}${one.endDay ? ` to ${dDate(istAt(one.endDay))}` : ""}`}><Link className="tm-btn sm alt" href="/team/marketing/">All campaigns</Link></Head>
      <Flash sp={sp} />
      <div className="tm-grid" style={{ marginBottom: 14 }}>
        <div className="tm-tile"><b>{dINR(one.approvedBudgetPaise)}</b><span>Approved budget</span><small>{dINR(one.spentPaise)} spent</small></div>
        <div className="tm-tile"><b>{one.leads}</b><span>Leads</span><small>{one.qualified} qualified · {one.won} signed up</small></div>
        <div className="tm-tile"><b>{dINR(one.cplPaise)}</b><span>Cost per lead</span><small>{one.cpqlPaise == null ? "no qualified leads yet" : `${dINR(one.cpqlPaise)} per qualified lead`}</small></div>
      </div>
      <section className="tm-card" aria-labelledby="h-st"><h2 id="h-st">Status <Status value={tone(one.status)} label={CS[one.status] ?? one.status} /></h2>
        <Next next={one.status === "planned" ? "Get a creative approved (and a budget, for paid ads), then set it live" : one.status === "live" ? "Record spend as it happens and hand qualified leads to Sales" : "Nothing more to do"} owner="Marketing" />
        {mayEdit ? <form action={campaignStatusAction} className="tm-row"><input type="hidden" name="id" value={one.id} /><Back value={back} />
          <Field label="Change status"><select name="status" defaultValue={one.status}>{CAMPAIGN_STATUSES.map((k) => <option key={k} value={k}>{CS[k]}</option>)}</select></Field><button className="tm-btn auto alt" type="submit">Save</button></form> : null}
        <Field label="Tracking link" hint="Use this link in the ad or message. Leads that come through it are counted for this campaign by themselves."><input type="text" readOnly value={one.link} /></Field>
      </section>
      <section className="tm-card" aria-labelledby="h-cr"><h2 id="h-cr">Creatives</h2>
        {one.creatives.length ? <ul className="tm-time">{one.creatives.map((x) => <li key={x.id}><b>{x.title}</b>{x.version > 1 ? ` (version ${x.version})` : ""} <Status value={x.status} label={AP[x.status] ?? x.status} />{x.link ? <> · <a href={x.link} target="_blank" rel="noreferrer noopener">Open</a></> : null}{x.fileId ? <> · <form action={creativeFileOpenAction} style={{ display: "inline" }}><input type="hidden" name="id" value={x.id} /><input type="hidden" name="back" value="/team/marketing/" /><button className="tm-link" type="submit">Open the file</button></form></> : null}{x.decisionNote ? <div className="tm-small tm-muted">Note: {x.decisionNote}</div> : null}
          {x.status === "pending" ? <Next next="The Marketing manager approves it in Approvals" owner="Marketing manager" /> : null}</li>)}</ul> : <p className="tm-muted">No creatives yet. A campaign needs one approved creative before it can go live.</p>}
        {mayCreate ? <form action={creativeSubmitAction}><input type="hidden" name="campaignId" value={one.id} /><Back value={back} />
          <div className="tm-row"><Field label="Creative name"><input type="text" name="title" required maxLength={160} /></Field><Field label="Link (https://…)"><input type="url" name="link" placeholder="https://" /></Field><Field label="Or upload (PDF, JPG, PNG)"><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" /></Field></div>
          <button className="tm-btn auto" type="submit">Send for approval</button></form> : null}
      </section>
      <section className="tm-card" aria-labelledby="h-bd"><h2 id="h-bd">Budget and spend</h2>
        {one.budgets.length ? <ul className="tm-time">{one.budgets.map((b) => <li key={b.id}><b>{dINR(b.amountPaise)}</b> — {b.reason} <Status value={b.status} label={AP[b.status] ?? b.status} />{b.status === "pending" ? <Next next="Finance decides in Approvals" owner={b.amountPaise > s.budgetOwnerAbovePaise ? "Owner" : "Finance Manager"} /> : null}</li>)}</ul> : <p className="tm-muted">No budget asked for yet.</p>}
        {mayCreate ? <form action={budgetRequestAction}><input type="hidden" name="campaignId" value={one.id} /><Back value={back} />
          <div className="tm-row"><Field label="Amount (₹)" hint={`Above ${dINR(s.budgetOwnerAbovePaise)} the owner decides.`}><input type="number" name="amount" required min={1} step="1" /></Field><Field label="What is it for?"><input type="text" name="reason" required maxLength={300} /></Field></div>
          <button className="tm-btn auto" type="submit">Ask for budget</button></form> : null}
        {mayEdit ? <form action={spendRecordAction} style={{ marginTop: 12 }}><input type="hidden" name="campaignId" value={one.id} /><Back value={back} />
          <div className="tm-row"><Field label="Day"><input type="date" name="day" required max={today} defaultValue={today} /></Field><Field label="Amount spent (₹)" hint={`${dINR(Math.max(0, one.approvedBudgetPaise - one.spentPaise))} of the approved budget is left.`}><input type="number" name="amount" required min={1} step="0.01" /></Field><Field label="Note"><input type="text" name="note" maxLength={200} /></Field></div>
          <button className="tm-btn auto alt" type="submit">Record spend</button></form> : null}
      </section>
      {mayCreate && mock ? <section className="tm-card" aria-labelledby="h-sim"><h2 id="h-sim">Lead form connection <Sim /></h2>
        <p className="tm-small tm-muted">Real leads arrive from the connected lead forms. In practice mode you can add one clearly labelled test lead to try the flow.</p>
        <form action={leadSimulateAction}><input type="hidden" name="campaignId" value={one.id} /><Back value={back} /><button className="tm-btn sm alt" type="submit">Add one simulated lead</button></form></section> : null}
    </>);
  }

  return (
    <>
      <Head title="Marketing" sub="Campaigns, creatives, budget, leads and the handoff to Sales." />
      <Flash sp={sp} />
      <Tabs base="/team/marketing/" tabs={[{ key: "campaigns", label: "Campaigns" }, { key: "leads", label: "Leads to hand over" }, { key: "results", label: "Results" }]} current={tab} />

      {tab === "campaigns" ? (<>
        <section className="tm-card" aria-labelledby="h-cal"><h2 id="h-cal">Campaign calendar</h2>
          {campaigns.length ? <table className="tm-table"><thead><tr><th>Campaign</th><th>Dates</th><th>Budget / spent</th><th>Leads</th><th>Status</th></tr></thead><tbody>
            {campaigns.map((c) => <tr key={c.id}><td data-l="Campaign"><Link href={`/team/marketing/?c=${c.id}`}><b>{c.name}</b></Link><div className="tm-small tm-muted">{CHANNELS.find((x) => x.key === c.channel)?.label ?? c.channel}</div></td><td data-l="Dates">{dDate(istAt(c.startDay))}{c.endDay ? ` to ${dDate(istAt(c.endDay))}` : ""}</td><td data-l="Budget / spent">{dINR(c.approvedBudgetPaise)} / {dINR(c.spentPaise)}</td><td data-l="Leads">{c.leads} ({c.qualified} qualified)</td><td data-l="Status"><Status value={tone(c.status)} label={CS[c.status] ?? c.status} /></td></tr>)}
          </tbody></table> : <p className="tm-muted">No campaigns yet. Plan the first one below.</p>}
        </section>
        {mayCreate ? <section className="tm-card" aria-labelledby="h-new"><h2 id="h-new">Plan a campaign</h2>
          <form action={campaignCreateAction}><Back value="/team/marketing/" />
            <div className="tm-row"><Field label="Name"><input type="text" name="name" required maxLength={120} /></Field><Field label="Channel"><select name="channel" required>{CHANNELS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
              <Field label="Starts"><input type="date" name="startDay" required defaultValue={today} /></Field><Field label="Ends (optional)"><input type="date" name="endDay" /></Field></div>
            <Field label="Goal"><input type="text" name="objective" maxLength={300} placeholder="For example: 40 leads from Surat textile sellers" /></Field>
            <button className="tm-btn auto" type="submit">Create campaign</button></form></section> : null}
      </>) : null}

      {tab === "leads" ? await (async () => {
        const q = await intakeQueue(ctx);
        const sales = await deptPeople("sales");
        const sources = await (await getDb()).select().from(schema.leadSources);
        return (<>
          <section className="tm-card" aria-labelledby="h-q"><h2 id="h-q">Leads to hand over</h2>
            <p className="tm-small tm-muted">Check the lead is a real business with a number that works, then hand it to Sales. Sales must call within {s.leadSlaHours} hours.</p>
            {q.length ? <ul className="tm-time">{q.map((l) => (
              <li key={l.id}><b>{l.name}</b>{l.company ? ` (${l.company})` : ""} · {l.mobile ?? "no mobile"}{l.city ? ` · ${l.city}` : ""} <Status value={l.sourceKey === "unknown" ? "on_hold" : "ok"} label={l.sourceKey === "unknown" ? "Source unknown" : sources.find((x) => x.key === l.sourceKey)?.label ?? l.sourceKey} />
                <div className="tm-small tm-muted">{l.campaign ? `Campaign: ${l.campaign}. ` : ""}{l.volume ? `Volume: ${l.volume}. ` : ""}Came in {dDate(l.createdAt)}</div>
                {l.sentBack ? <div className="tm-flash err" role="note">Sales sent this back: {l.sentBack}</div> : null}
                {mayEdit ? <form action={leadHandoffAction} className="tm-row"><input type="hidden" name="id" value={l.id} /><Back value="/team/marketing/?tab=leads" />
                  <Field label="One line for Sales"><input type="text" name="note" required maxLength={300} /></Field>
                  <Field label="Give to"><select name="toUserId"><option value="">Whoever is free (automatic)</option>{sales.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                  <button className="tm-btn auto" type="submit">{l.sentBack ? "Hand over again" : "Hand to Sales"}</button></form> : null}
              </li>))}</ul> : <p className="tm-muted">Nothing waiting. New leads from the last 60 days that are not yet with Sales appear here.</p>}
          </section>
          {mayCreate ? <section className="tm-card" aria-labelledby="h-add"><h2 id="h-add">Add a lead by hand</h2>
            <form action={leadAddAction}><Back value="/team/marketing/?tab=leads" />
              <div className="tm-row"><Field label="Name"><input type="text" name="name" required maxLength={120} /></Field><Field label="Mobile"><input type="tel" name="mobile" inputMode="numeric" maxLength={15} /></Field><Field label="Email"><input type="email" name="email" /></Field></div>
              <div className="tm-row"><Field label="Business"><input type="text" name="company" maxLength={120} /></Field><Field label="City"><input type="text" name="city" maxLength={80} /></Field><Field label="Campaign"><select name="campaignId"><option value="">None</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                <Field label="Where from" hint="If you do not know, leave it as unknown. Do not guess."><select name="source" defaultValue="unknown">{sources.filter((x) => x.active).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field></div>
              <p className="tm-small tm-muted">If this mobile number is already a lead, no second lead is made.</p>
              <button className="tm-btn auto" type="submit">Add lead</button></form></section> : null}
        </>);
      })() : null}

      {tab === "results" ? await (async () => {
        const k = await marketingKpis(ctx, 30);
        return (<>
          <div className="tm-grid" style={{ marginBottom: 14 }}>
            <div className="tm-tile"><b>{dINR(k.spentPaise)}</b><span>Spent</span><small>last 30 days</small></div>
            <div className="tm-tile"><b>{k.leads}</b><span>Leads</span><small>{k.qualified} qualified</small></div>
            <div className="tm-tile"><b>{dINR(k.cplPaise)}</b><span>Cost per lead</span><small>{k.cpqlPaise == null ? "no qualified leads yet" : `${dINR(k.cpqlPaise)} per qualified lead`}</small></div>
            <div className="tm-tile"><b>{k.unknown}</b><span>Source unknown</span><small>{k.unknownShare}% of leads. These are never guessed.</small></div>
          </div>
          <section className="tm-card" aria-labelledby="h-src"><h2 id="h-src">Where leads came from</h2>
            {k.sources.length ? <table className="tm-table"><thead><tr><th>Source</th><th>Leads</th><th>Qualified</th><th>Signed up</th></tr></thead><tbody>
              {k.sources.map((r) => <tr key={r.key}><td data-l="Source">{r.key === "unknown" ? "Unknown source" : r.label}</td><td data-l="Leads">{r.leads}</td><td data-l="Qualified">{r.qualified}</td><td data-l="Signed up">{r.won}</td></tr>)}
            </tbody></table> : <p className="tm-muted">No leads in the last 30 days.</p>}
            <p className="tm-small tm-muted">Cost per lead uses spend recorded on campaigns here. Leads from older channels get their source labelled every hour.</p>
          </section></>);
      })() : null}
    </>
  );
}
