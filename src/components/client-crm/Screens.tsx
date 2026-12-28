import "@/styles/sales360.css";
import "@/styles/simple-crm.css";
import "@/styles/client-crm.css";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SimpleCrm } from "@/components/sales360/SimpleCrm";
import { WorkPill } from "@/components/sales360/WorkPill";
import { CrmEnvProvider } from "@/components/sales360/crm-env";
import { API, type Area, BASE, pageCrmActor } from "@/server/client-crm/actor";
import { connection, type Connection } from "@/server/client-crm/connections";
import { CrmError, boxCounts, boxList, boxOf, isMgr, leadFor, markOrdered, namesOf, people, report, settings, stepCounts, timeline } from "@/server/client-crm/core";
import { facebookReady } from "@/server/client-crm/meta";
import { staffList } from "@/server/client-crm/staff";
import { businessName, cards, readyMessages } from "@/server/client-crm/view";
import { chat, inbox, templates, webhookSetup } from "@/server/client-crm/whatsapp";
import { CLIENT_BOXES, CLIENT_SOURCE, ROLE_NAME, clientBoxLabel, isClientBox } from "@/lib/client-crm";
import { istShort } from "@/lib/crm";
import { FOLLOW_UP_PRESETS, QUALITIES } from "@/lib/sales360";
import { type BoxKey, SUB_BOXES } from "@/lib/simple-crm";
import { Chat, ChatToLead, ClientTools, MessagesForm, MetaConnect, PasswordForm, ProfileForm, Team, WhatsAppConnect } from "./Forms";
import { CrmTabs } from "./Tabs";

/**
 * Screens of a customer account's own CRM. The same ones at /portal/crm/ (account owner) and /client-crm/ (their
 * staff); `area` only says which login is read. The boxes, cards, calls and Start Working are Admin's own SimpleCrm.
 */
const ORIGIN = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");

/** Heading, tabs and the addresses for the shared CRM components. Also the login check of every page below it. */
export async function CrmFrame({ area, logout, children }: { area: Area; logout?: React.ReactNode; children: React.ReactNode }) {
  const a = await pageCrmActor(area), base = BASE[area], mgr = isMgr(a);
  const tabs = [{ href: base, label: "Leads" }, { href: `${base}chats/`, label: "WhatsApp chats" }, ...(mgr ? [{ href: `${base}reports/`, label: "Reports" }] : []),
    ...(a.role === "owner" ? [{ href: `${base}team/`, label: "Sales staff" }, { href: `${base}connect/`, label: "Connect Meta & WhatsApp" }] : [{ href: `${base}account/`, label: "My login" }])];
  return (
    <CrmEnvProvider value={{ client: true, simpleApi: API[area], api: API[area], home: base, leadBase: `${base}lead/` }}>
      <div className="s3">
        <div className="s3-top"><div><h1>CRM</h1><p className="s3-sub">{await businessName(a.orgId)} · {a.name} ({ROLE_NAME[a.role]})</p></div>{logout}</div>
        <CrmTabs items={tabs} />
        {children}
      </div>
      {area === "staff" && <WorkPill uid={a.userId} />}
    </CrmEnvProvider>
  );
}

const opt = (x: { key: string; label: string }) => ({ key: x.key, label: x.label });
const shared = async (orgId: string, name: string) => ({ stages: [], closeReasons: [], outcomes: [], presets: FOLLOW_UP_PRESETS.map(opt), priorities: QUALITIES.map(opt), messages: await readyMessages(orgId), planMessages: [], me: name });
const WORK_ORDER: BoxKey[] = ["first_call", "need_call", "not_connected", "potential"];
export type HomeParams = Promise<{ box?: string; q?: string; page?: string; owner?: string; work?: string; step?: string; leads?: string }>;

export async function HomeScreen({ area, searchParams }: { area: Area; searchParams: HomeParams }) {
  const a = await pageCrmActor(area), sp = await searchParams, mgr = isMgr(a), work = sp.work === "1";
  if (!work) await markOrdered(a.orgId).catch((e) => console.error("[client crm] orders", (e as Error).message));
  const q = String(sp.q ?? "").trim(), owner = mgr ? String(sp.owner ?? "") : "";
  const boxes = CLIENT_BOXES.filter((b) => mgr || b.key !== "ready"), counts = await boxCounts(a, { q, owner });
  const start: BoxKey = mgr ? "ready" : "first_call";
  const box: BoxKey = isClientBox(sp.box) && boxes.some((b) => b.key === sp.box) ? sp.box : work ? WORK_ORDER.find((k) => counts[k]) ?? start : [start, ...boxes.map((b) => b.key)].find((k) => counts[k]) ?? start;
  const subs = SUB_BOXES[box], step = subs && /^[1-4]$/.test(sp.step ?? "") ? Number(sp.step) : 0;
  const ids = work ? String(sp.leads ?? "").split(",").filter((x) => /^[\w-]{3,40}$/.test(x)) : [];
  const [list, team, stepN, sh] = await Promise.all([boxList(a, box, { q, page: Number(sp.page) || 1, owner, step, ids }), mgr ? people(a.orgId) : [], subs ? stepCounts(a, box, { q, owner }) : [], shared(a.orgId, a.name)]);
  return (
    <SimpleCrm key={`${box}|${step}|${work}|${list.page}|${q}|${owner}`} boxes={boxes.map((b) => ({ key: b.key, label: b.label, hint: b.hint, tone: b.tone, account: false, n: counts[b.key] }))}
      steps={(subs ?? []).map((label, i) => ({ n: i + 1, label, count: stepN[i] ?? 0 }))} step={step} box={box} cards={await cards(a, list.rows)} total={list.total} page={list.page} pages={list.pages} q={q} owner={owner} work={work}
      live={null} uid={a.userId} manager={mgr} people={team.map((p) => ({ id: p.id, name: p.name, open: p.open }))} shared={sh} tools={<ClientTools manager={mgr} />} />
  );
}

const ICON: Record<string, string> = { created: "🆕", call: "📞", note: "📝", form: "📋", whatsapp: "💬", wa_out: "💬", wa_in: "📩", assign: "👤", follow_up: "⏰", status: "➜" };
export async function LeadScreen({ area, id }: { area: Area; id: string }) {
  const a = await pageCrmActor(area);
  const l = await leadFor(a, id).catch((e) => { if (e instanceof CrmError) return null; throw e; });
  if (!l) notFound();
  const mgr = isMgr(a), box = boxOf(l), wa = await connection(a.orgId, "whatsapp");
  const [list, team, sh, history, names, talk] = await Promise.all([boxList(a, box, { ids: [l.id] }), mgr ? people(a.orgId) : [], shared(a.orgId, a.name), timeline(a, l.id), namesOf(a.orgId), chat(a, l.id)]);
  let tpl: Array<{ name: string; body: string }> = [], tplError = "";
  if (wa && !talk.open) try { tpl = (await templates(a)).map((t) => ({ name: t.name, body: t.body })); } catch (e) { tplError = e instanceof CrmError ? e.message : "Your templates could not be read from Meta. Please try again."; }
  const answers = (Array.isArray(l.answers) ? l.answers : []) as Array<{ q: string; a: string }>;
  return (
    <>
      <p className="sc-note"><Link className="link" href={`${BASE[area]}?box=${box}#leads`} prefetch={false}>← {clientBoxLabel(box)}</Link></p>
      <div className="s3-grid two">
        <div>
          <SimpleCrm single boxes={CLIENT_BOXES.map((b) => ({ key: b.key, label: b.label, hint: b.hint, tone: b.tone, account: false, n: 0 }))} steps={[]} step={0} box={box} cards={await cards(a, list.rows)} total={1} page={1} pages={1} q="" owner="" work={false}
            live={null} uid={a.userId} manager={mgr} people={team.map((p) => ({ id: p.id, name: p.name, open: p.open }))} shared={sh} />
          {answers.length > 0 && <section className="s3-card"><h2>Form answers</h2><dl className="s3-facts">{answers.map((x, i) => <div key={i}><dt>{x.q}</dt><dd>{x.a}</dd></div>)}</dl>
            <p className="s3-muted">{[l.campaign && `Campaign: ${l.campaign}`, l.adName && `Ad: ${l.adName}`, l.formName && `Form: ${l.formName}`].filter(Boolean).join(" · ")}</p></section>}
          <section className="s3-card" id="profile"><h2>Details</h2><ProfileForm key={l.updatedAt.toISOString()} id={l.id} v={{ name: l.name, mobile: l.mobile ?? "", email: l.email ?? "", city: l.city ?? "", company: l.company ?? "", interest: l.interest ?? "" }} /></section>
        </div>
        <div>
          <section className="s3-card" id="wa"><h2>WhatsApp</h2>
            {wa ? <Chat id={l.id} open={talk.open} templates={tpl} tplError={tplError} rows={talk.rows.map((r) => ({ id: r.id, out: r.direction === "out", body: r.body, at: istShort(r.createdAt), by: r.byUserId ? names.get(r.byUserId) ?? "" : "", status: r.direction === "out" ? r.status ?? "" : "", error: r.error ?? "" }))} />
              : <p className="s3-muted">The WhatsApp button opens this chat on your phone.{a.role === "owner" && <> To send and receive here, <Link className="link" href={`${BASE[area]}connect/#whatsapp`}>connect your number</Link>.</>}</p>}
          </section>
          <section className="s3-card"><h2>History</h2>
            <ul className="cc-list">{history.map((h) => <li key={h.id}><div>{ICON[h.kind] ?? "•"} <span style={{ whiteSpace: "pre-wrap" }}>{h.kind === "created" ? `Lead came (${CLIENT_SOURCE[l.source] ?? l.source})` : h.body}</span><small>{[istShort(h.createdAt), h.byUserId ? names.get(h.byUserId) ?? "" : ""].filter(Boolean).join(" · ")}</small></div></li>)}</ul>
          </section>
        </div>
      </div>
    </>
  );
}

export async function ChatsScreen({ area }: { area: Area }) {
  const a = await pageCrmActor(area), [box, wa] = await Promise.all([inbox(a), connection(a.orgId, "whatsapp")]);
  return (
    <>
      {!wa && <section className="s3-card"><h2>No WhatsApp number connected</h2><p className="s3-muted">You can still message every lead with its WhatsApp button; that opens on your phone.{a.role === "owner" && <> To see replies here, <Link className="link" href={`${BASE[area]}connect/#whatsapp`}>connect your number</Link>.</>}</p></section>}
      <section className="s3-card"><h2>Leads who wrote</h2>
        {!box.leads.length && <p className="sc-empty">No messages yet.</p>}
        <ul className="cc-list">{box.leads.map((l) => <li key={l.id}><div><Link className="link" href={`${BASE[area]}lead/${l.id}/#wa`} prefetch={false}><b>{l.name}</b></Link><small>{l.mobile} · {l.at ? istShort(l.at) : ""}</small></div>{l.unread > 0 && <span className="s3-unread">{l.unread}</span>}</li>)}</ul></section>
      {box.others.length > 0 && <section className="s3-card"><h2>Other people who wrote</h2><p className="s3-muted">Not leads yet. Add the ones who want to buy.</p>
        <ul className="cc-list">{box.others.map((o) => <li key={o.mobile}><div><b>{o.name || o.mobile}</b><small>{o.mobile} · {istShort(o.at)}</small>{o.body}</div><div><ChatToLead mobile={o.mobile} /></div></li>)}</ul></section>}
    </>
  );
}

export async function ReportsScreen({ area }: { area: Area }) {
  const a = await pageCrmActor(area);
  if (!isMgr(a)) notFound();
  const r = await report(a);
  return (
    <>
      <section className="s3-card"><h2>Sales staff</h2><div className="cc-scroll"><table className="s3-tbl"><thead><tr><th>Name</th><th>Calls today</th><th>Calls, 7 days</th><th>Open leads</th><th>Follow-ups late</th><th>Potential</th><th>Customers</th></tr></thead>
        <tbody>{r.people.map((p) => <tr key={p.id}><td><b>{p.name}</b></td><td>{p.today}</td><td>{p.week}</td><td>{p.open}</td><td>{p.late}</td><td>{p.potential}</td><td>{p.won}</td></tr>)}</tbody></table></div></section>
      <section className="s3-card"><h2>Where the leads came from</h2>{!r.sources.length ? <p className="sc-empty">No leads yet.</p> : <div className="cc-scroll"><table className="s3-tbl"><thead><tr><th>Source</th><th>Leads</th><th>Potential</th><th>Customers</th></tr></thead>
        <tbody>{r.sources.map((s, i) => <tr key={i}><td>{[CLIENT_SOURCE[s.source] ?? s.source, s.campaign].filter(Boolean).join(" · ")}</td><td>{s.n}</td><td>{s.potential}</td><td>{s.won}</td></tr>)}</tbody></table></div>}</section>
    </>
  );
}

export async function TeamScreen({ area }: { area: Area }) {
  const a = await pageCrmActor(area);
  if (a.role !== "owner") notFound();
  const [rows, load, s] = await Promise.all([staffList(a.orgId), people(a.orgId), settings(a.orgId)]);
  return <Team loginUrl={`${ORIGIN()}/client-crm/login/`} autoAssign={s.autoAssign} rows={rows.map((r) => ({ ...r, mobile: r.mobile ?? "", email: r.email ?? "", open: load.find((p) => p.id === r.id)?.open ?? 0 }))} />;
}

/** What is really known about a connection, never more. */
function status(c: Connection | null, kind: "meta" | "whatsapp") {
  if (!c) return null;
  const cfg = c.config as { polledAt?: number; forms?: number }, at = (d: Date | null) => (d ? istShort(d) : "");
  if (c.lastError) return { name: c.name, state: "bad" as const, line: `Not working: ${c.lastError} (last good check ${at(c.lastOkAt) || "never"})` };
  if (kind === "meta") return cfg.polledAt ? { name: c.name, state: "ok" as const, line: `Working. ${cfg.forms ?? 0} lead form${cfg.forms === 1 ? "" : "s"}, last checked ${istShort(new Date(cfg.polledAt * 1000))}. New leads are checked every 5 minutes.` } : { name: c.name, state: "wait" as const, line: "Connected. The first check for leads is on its way." };
  return c.lastEventAt ? { name: c.name, state: "ok" as const, line: `Working both ways. Last event from WhatsApp ${at(c.lastEventAt)}.` } : { name: c.name, state: "wait" as const, line: "Number and token checked: sending is possible. Nothing has come in from WhatsApp yet: do step 2, then send a test message to this number." };
}
export async function ConnectScreen({ area, searchParams }: { area: Area; searchParams: Promise<{ err?: string; pages?: string }> }) {
  const a = await pageCrmActor(area), sp = await searchParams;
  if (a.role !== "owner") notFound();
  const [meta, login, wa, hook, s] = await Promise.all([connection(a.orgId, "meta"), connection(a.orgId, "meta_login"), connection(a.orgId, "whatsapp"), webhookSetup(a), settings(a.orgId)]);
  const fresh = login && Date.now() - +login.createdAt < 3600_000 ? ((login.config as { pages?: Array<{ id: string; name: string }> }).pages ?? []) : [];
  return (
    <>
      {sp.err && <p className="s3-msg err" role="alert">{String(sp.err).slice(0, 300)}</p>}
      <MetaConnect conn={status(meta, "meta")} facebook={facebookReady()} pages={fresh} />
      <WhatsAppConnect conn={status(wa, "whatsapp")} hook={hook && { url: `${ORIGIN()}${hook.path}`, verifyToken: hook.verifyToken }} />
      <MessagesForm list={s.messages} />
    </>
  );
}
export async function AccountScreen({ area }: { area: Area }) {
  const a = await pageCrmActor(area);
  if (a.role === "owner") notFound();
  return <section className="s3-card"><h2>Change my password</h2><PasswordForm /></section>;
}
