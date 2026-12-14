"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { DELAY_BUCKETS, NOTIFY_CATEGORIES, SCORE_KEYS, COMMITMENT_KINDS, MEETING_STATUSES } from "@/lib/crm-app";
import { crmLogout } from "@/server/crm-app/auth-actions";
import { type Me, Chips, Empty, Loading, Sheet, Tag, ago, fmtT, isAdmin, post, until, useAct, useToast, useView } from "./ui";
import { CloseMeetingSheet } from "./Lead";
import { enablePush } from "./CrmApp";

export function More({ me, info }: { me: Me; info: any }) {
  const admin = isAdmin(me);
  const items: Array<[string, string, string]> = [
    ["/crm/work/", "▶", "Start My Work"], ["/crm/followups/", "⏰", "Follow-ups"], ["/crm/whatsapp/", "💬", "WhatsApp inbox"], ["/crm/meetings/", "📅", "Meetings & demos"],
    ["/crm/commitments/", "🤝", "Customer promises"], ["/crm/remarks/", "📌", admin ? "Instructions & answers" : "Admin instructions"], ["/crm/negligence/", "⚠️", admin ? "Delays & negligence" : "My delays"],
    ["/crm/daily/", "📋", "Daily report"], ["/crm/leaderboard/", "🏆", "Leaderboard"], [`/crm/team/${me.id}/`, "👤", "My profile & performance"],
    ...(admin ? [["/crm/attendance/", "🕘", "Attendance"], ["/crm/timeline/", "🧾", "Activity timeline"], ["/crm/reports/", "📊", "Reports"]] as Array<[string, string, string]> : []),
    ["/crm/bell/", "🔔", "Notifications"], ["/crm/settings/", "⚙️", "Settings"],
  ];
  return (
    <>
      <div className="ca-card ca-row sp"><div><b>{me.name}</b><div className="ca-small">{info?.title ?? me.role}</div></div><form action={crmLogout}><button className="ca-btn l sm">Log out</button></form></div>
      <div className="ca-grid">{items.map(([href, icon, label]) => <Link key={href} href={href} className="ca-tile"><div className="v">{icon}</div><div className="l">{label}</div></Link>)}</div>
      <p className="ca-small" style={{ marginTop: 14 }}>The full admin panel stays on the website: <a href="/admin/sales360/" style={{ color: "var(--ca-blue)" }}>Sales360</a>.</p>
    </>
  );
}

const FU = [{ key: "today", label: "Today" }, { key: "overdue", label: "Overdue" }, { key: "upcoming", label: "Upcoming" }, { key: "completed", label: "Completed" }, { key: "missed", label: "Missed" }, { key: "rescheduled", label: "Rescheduled" }] as const;
export function Followups({ me, tab }: { me: Me; tab: string }) {
  const router = useRouter();
  const [user, setUser] = useState("");
  const people = useView(isAdmin(me) ? "people" : null);
  const v = useView("followups", { tab, user }, 60_000);
  return (
    <>
      <Chips items={FU} value={tab} onChange={(k) => router.push(`/crm/followups/?tab=${k}`)} />
      {people.data && <select value={user} onChange={(e) => setUser(e.target.value)} style={{ marginTop: 6 }}><option value="">Everyone</option>{people.data.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : v.data.rows.length === 0 ? <Empty>No follow-ups here.</Empty> : (
        <div className="ca-list" style={{ marginTop: 8 }}>
          {v.data.rows.map((r: any, i: number) => (
            <Link key={`${r.leadId}${i}`} href={`/crm/lead/${r.leadId}/`} className="ca-item">
              <div className="t"><span>#VS-{r.leadNo} {r.lead}</span>{r.delay ? <Tag tone={r.delayMin > 0 ? "red" : "green"}>{r.delay}</Tag> : <Tag tone="blue">{until(r.dueAt)}</Tag>}</div>
              <div className="s">
                <span>Due {fmtT(r.dueAt)}</span>{r.doneAt && <span>· done {fmtT(r.doneAt)}</span>}
                {r.reschedules > 0 && <Tag tone={r.flagged ? "red" : "orange"}>moved {r.reschedules}× (first {fmtT(r.originalAt)})</Tag>}
                {isAdmin(me) && <span>· {r.user}</span>}
              </div>
              {r.outcome && <div className="ca-small" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.outcome}</div>}
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

export function Inbox({ me }: { me: Me }) {
  const [tab, setTab] = useState("all"); const [q, setQ] = useState("");
  const v = useView("inbox", { tab, q }, 30_000);
  return (
    <>
      <div className="ca-search"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" /></div>
      <Chips items={[{ key: "all", label: "All" }, { key: "unread", label: "Unread" }, { key: "reply", label: "Needs reply" }, { key: "optout", label: "Opted out" }]} value={tab} onChange={setTab} />
      <p className="ca-small">Chats on the Vishwaship WhatsApp number (verified). Personal WhatsApp is never read.</p>
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : v.data.length === 0 ? <Empty>No chats.</Empty> : (
        <div className="ca-list">
          {v.data.map((c: any) => (
            <Link key={c.id} href={`/crm/whatsapp/${c.id}/`} className="ca-item">
              <div className="t"><span>{c.company || c.name}</span><span className="ca-small">{ago(c.at)}</span></div>
              <div className="s"><span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.preview}</span>{c.waUnread > 0 && <Tag tone="red">{c.waUnread}</Tag>}{c.needsReply && <Tag tone="orange">Reply</Tag>}{isAdmin(me) && c.owner && <span>· {c.owner}</span>}</div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

export function Chat({ me, id }: { me: Me; id: string }) {
  const v = useView("chat", { id }, 20_000);
  const [text, setText] = useState(""); const [tpl, setTpl] = useState(false);
  const { busy, run } = useAct();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView(); }, [v.data?.chat?.length]);
  if (!v.data) return <Loading err={v.err} reload={v.reload} />;
  const d = v.data;
  return (
    <>
      <div className="ca-card ca-row sp"><div><b>{d.lead.company || d.lead.name}</b><div className="ca-small">{d.lead.mobile} · {d.windowOpen ? "24-hour window open" : "Window closed — templates only"}</div></div><Link href={`/crm/lead/${id}/`} className="ca-btn l sm">Lead ›</Link></div>
      {!d.connected && <div className="ca-err">The Vishwaship WhatsApp number is not connected for the CRM yet.</div>}
      <div className="ca-chat">
        {d.chat.map((m: any) => (
          <div key={m.id} className={`ca-msg ${m.dir === "in" ? "in" : "out"}`}>
            {m.text}{m.mediaUrl && <div><a href={m.mediaUrl} target="_blank" rel="noreferrer">📎 media</a></div>}
            <div className="m">{m.dir === "manual" ? "Plan message (staff reported)" : m.by ?? ""} · {fmtT(m.at)}{m.status ? ` · ${m.status}` : ""}{m.error ? ` · ${m.error}` : ""}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      {d.connected && (
        <div className="ca-card" style={{ position: "sticky", bottom: 70, marginTop: 10 }}>
          {d.windowOpen ? (
            <div className="ca-row"><textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} style={{ flex: 1, minHeight: 44 }} placeholder="Type a message" />
              <button className="ca-btn g" disabled={busy || !text.trim()} onClick={() => run(async () => { await post({ op: "wa_text", id, text: text.trim() }); setText(""); await v.reload(); })}>Send</button></div>
          ) : <button className="ca-btn g full" onClick={() => setTpl(true)}>Send approved template</button>}
          {d.windowOpen && d.templates.length > 0 && <button className="ca-btn l sm" style={{ marginTop: 6 }} onClick={() => setTpl(true)}>Templates</button>}
        </div>
      )}
      {tpl && (
        <Sheet title="Approved templates" onClose={() => setTpl(false)}>
          {d.templatesError && <div className="ca-err">{d.templatesError}</div>}
          <div className="ca-list">{d.templates.map((t: any) => (
            <button key={t.name} className="ca-opt" disabled={busy} onClick={() => run(async () => { await post({ op: "wa_template", id, template: t.name }); setTpl(false); await v.reload(); }, "Template sent")}>
              <b>{t.name}</b><div className="ca-small" style={{ whiteSpace: "pre-wrap" }}>{(t.body ?? "").slice(0, 200)}</div>
            </button>
          ))}</div>
        </Sheet>
      )}
      {void me}
    </>
  );
}

const ACTIONS = [{ key: "", label: "All" }, { key: "first_call", label: "First call" }, { key: "first_wa", label: "First WhatsApp" }, { key: "followup", label: "Follow-up" }, { key: "reply", label: "Reply" }, { key: "commitment", label: "Promise" }, { key: "demo", label: "Demo" }, { key: "registration", label: "Registration" }, { key: "kyc", label: "KYC" }, { key: "first_shipment", label: "First shipment" }];
/** Delay & negligence monitor (§12–13): business-hours delays, buckets, levels, exceptions. */
export function Negligence({ me }: { me: Me }) {
  const sp = useSearchParams();
  const [action, setAction] = useState(sp?.get("action") ?? ""); const [bucket, setBucket] = useState(""); const [user, setUser] = useState("");
  const people = useView(isAdmin(me) ? "people" : null);
  const v = useView("negligence", { action, bucket, user }, 60_000);
  const [remark, setRemark] = useState<any>(null);
  return (
    <>
      <Chips items={ACTIONS.map((a) => ({ ...a, n: a.key ? v.data?.actions?.[a.key] ?? 0 : undefined }))} value={action} onChange={setAction} />
      <div style={{ marginTop: 6 }}><Chips items={[{ key: "", label: "Any delay" }, ...DELAY_BUCKETS.map((b) => ({ key: b.key, label: b.label, n: v.data?.buckets?.[b.key] ?? 0 }))]} value={bucket} onChange={setBucket} /></div>
      {people.data && <select value={user} onChange={(e) => setUser(e.target.value)} style={{ marginTop: 6 }}><option value="">Everyone</option>{people.data.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      <p className="ca-small">Delays count working hours only. L1 reminder · L2 manager · L3 admin · L4 reassignment suggested. Leave / holidays are shown as exceptions.</p>
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : v.data.items.length === 0 ? <Empty>No delays. 👍</Empty> : (
        <div className="ca-list">
          {v.data.items.map((x: any, i: number) => (
            <div key={`${x.leadId}${x.actionKey}${i}`} className="ca-item">
              <Link href={`/crm/lead/${x.leadId}/`}>
                <div className="t"><span>#VS-{x.leadNo} {x.lead}</span><Tag tone={x.level >= 3 ? "red" : x.level === 2 ? "orange" : "grey"}>L{x.level} · {x.delay}</Tag></div>
                <div className="s"><b>{x.action}</b><span>· {x.user}</span><span>· due {fmtT(x.dueAt)}</span>{x.previousDelays > 0 && <Tag tone="orange">{x.previousDelays} earlier delays</Tag>}{x.exception && <Tag tone="blue">{x.exception}</Tag>}</div>
                {x.explanation && <div className="ca-small">Explanation: {x.explanation}</div>}
              </Link>
              {isAdmin(me) && x.userId && <div className="ca-acts"><button className="ca-btn l sm" onClick={() => setRemark(x)}>Ask for explanation</button></div>}
            </div>
          ))}
        </div>
      )}
      {remark && <AskSheet x={remark} onClose={() => setRemark(null)} />}
    </>
  );
}
function AskSheet({ x, onClose }: { x: any; onClose: () => void }) {
  const [t, setT] = useState(`${x.action} for #VS-${x.leadNo} ${x.lead} is delayed by ${x.delay}. Please explain and complete it today.`);
  const { busy, run } = useAct();
  return (
    <Sheet title={`Ask ${x.user}`} onClose={onClose}>
      <textarea value={t} onChange={(e) => setT(e.target.value)} maxLength={2000} />
      <button className="ca-btn o full" style={{ marginTop: 10 }} disabled={busy} onClick={() => run(async () => { await post({ op: "remark", userId: x.userId, leadId: x.leadId, about: `delay:${x.actionKey}`, instruction: t, priority: x.level >= 3 ? "high" : "normal", due: "" }); onClose(); }, "Sent")}>Send</button>
    </Sheet>
  );
}

/** Admin remarks & instructions (§30): the employee answers, the admin reviews and closes. */
export function Remarks({ me }: { me: Me }) {
  const admin = isAdmin(me);
  const [open, setOpen] = useState("1");
  const v = useView("remarks", { open });
  const [ans, setAns] = useState<any>(null);
  const { busy, run } = useAct();
  return (
    <>
      <Chips items={[{ key: "1", label: "Open" }, { key: "", label: "All" }]} value={open} onChange={setOpen} />
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : v.data.length === 0 ? <Empty>No instructions.</Empty> : (
        <div className="ca-list" style={{ marginTop: 8 }}>
          {v.data.map((r: any) => (
            <div key={r.id} className="ca-item">
              <div className="t"><span style={{ whiteSpace: "normal" }}>{r.instruction}</span><Tag tone={r.status === "closed" ? "grey" : r.status === "answered" ? "blue" : r.priority === "high" || r.priority === "urgent" ? "red" : "orange"}>{r.status}</Tag></div>
              <div className="s">{r.by} → {r.user} · {fmtT(r.createdAt)}{r.dueAt ? ` · due ${fmtT(r.dueAt)}` : ""}{r.lead && <Link href={`/crm/lead/${r.leadId}/`} style={{ color: "var(--ca-blue)" }}>· {r.lead}</Link>}</div>
              {r.response && <div style={{ marginTop: 4, fontSize: 14 }}><Tag tone="blue">Answer</Tag> {r.response} <span className="ca-small">({fmtT(r.respondedAt)})</span></div>}
              <div className="ca-acts">
                {r.userId === me.id && r.status !== "closed" && <button className="ca-btn o sm" onClick={() => setAns(r)}>{r.response ? "Update answer" : "Answer"}</button>}
                {admin && r.status !== "closed" && <button className="ca-btn l sm" disabled={busy} onClick={() => run(async () => { await post({ op: "remark_close", id: r.id }); await v.reload(); }, "Closed")}>Mark reviewed</button>}
              </div>
            </div>
          ))}
        </div>
      )}
      {ans && <AnswerSheet r={ans} onClose={() => setAns(null)} onSaved={() => { setAns(null); void v.reload(); }} />}
    </>
  );
}
function AnswerSheet({ r, onClose, onSaved }: { r: any; onClose: () => void; onSaved: () => void }) {
  const [t, setT] = useState(r.response ?? "");
  const { busy, run } = useAct();
  return (
    <Sheet title="Your answer" onClose={onClose}>
      <p className="ca-muted">{r.instruction}</p>
      <textarea value={t} onChange={(e) => setT(e.target.value)} maxLength={2000} autoFocus />
      <button className="ca-btn o full" style={{ marginTop: 10 }} disabled={busy || t.trim().length < 2} onClick={() => run(async () => { await post({ op: "remark_answer", id: r.id, response: t.trim() }); onSaved(); }, "Answer sent")}>Send answer</button>
    </Sheet>
  );
}

export function Meetings({ me }: { me: Me }) {
  const sp = useSearchParams();
  const [status, setStatus] = useState(sp?.get("status") ?? "upcoming");
  const v = useView("meetings", { status });
  const [close, setClose] = useState<any>(null);
  return (
    <>
      <Chips items={[{ key: "upcoming", label: "Upcoming" }, { key: "missed", label: "Not closed" }, ...MEETING_STATUSES.filter((s) => s.key !== "planned")]} value={status} onChange={setStatus} />
      <p className="ca-small">Meetings are completed only when the employee closes them with what happened (staff reported). Opening a link does not complete a meeting.</p>
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : v.data.length === 0 ? <Empty>No meetings.</Empty> : (
        <div className="ca-list">
          {v.data.map((m: any) => (
            <div key={m.id} className="ca-item">
              <div className="t"><span>{m.title}</span><Tag tone={m.status === "done" ? "green" : m.status === "planned" ? "blue" : "grey"}>{MEETING_STATUSES.find((s) => s.key === m.status)?.label ?? m.status}</Tag></div>
              <div className="s">{fmtT(m.startsAt)} · {m.leadId ? <Link href={`/crm/lead/${m.leadId}/`} style={{ color: "var(--ca-blue)" }}>#VS-{m.leadNo} {m.lead}</Link> : "—"}{isAdmin(me) && ` · ${m.user}`}</div>
              {m.feedback && <div className="ca-small">{m.feedback}</div>}
              <div className="ca-acts">
                {m.link && <a className="ca-btn l sm" href={m.link} target="_blank" rel="noreferrer">Open link</a>}
                {m.status === "planned" && (m.userId === me.id || isAdmin(me)) && <button className="ca-btn o sm" onClick={() => setClose(m)}>Close meeting</button>}
              </div>
            </div>
          ))}
        </div>
      )}
      {close && <CloseMeetingSheet m={close} onClose={() => setClose(null)} onSaved={() => { setClose(null); void v.reload(); }} />}
    </>
  );
}

export function Commitments({ me }: { me: Me }) {
  const [open, setOpen] = useState("1");
  const v = useView("commitments", { open });
  const { busy, run } = useAct();
  return (
    <>
      <Chips items={[{ key: "1", label: "Open" }, { key: "", label: "All" }]} value={open} onChange={setOpen} />
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : v.data.length === 0 ? <Empty>No promises.</Empty> : (
        <div className="ca-list" style={{ marginTop: 8 }}>
          {v.data.map((p: any) => (
            <div key={p.id} className="ca-item">
              <Link href={`/crm/lead/${p.leadId}/`}>
                <div className="t"><span>{COMMITMENT_KINDS.find((k) => k.key === p.kind)?.label ?? p.kind}: {p.details}</span><Tag tone={p.overdue ? "red" : p.status === "done" ? "green" : "orange"}>{p.overdue ? "Overdue" : p.status}</Tag></div>
                <div className="s">#VS-{p.leadNo} {p.lead} · due {fmtT(p.dueAt)}{isAdmin(me) ? ` · ${p.user}` : ""}{p.doneAt ? ` · done ${fmtT(p.doneAt)}` : ""}</div>
              </Link>
              {p.status === "open" && p.userId === me.id && <div className="ca-acts"><button className="ca-btn g sm" disabled={busy} onClick={() => run(async () => { await post({ op: "commitment_close", id: p.id, status: "done", reason: "" }); await v.reload(); }, "Done")}>Mark done</button></div>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function BellScreen({ me, onRead }: { me: Me; onRead: () => void }) {
  const [cat, setCat] = useState("");
  const v = useView("bell", { category: cat }, 30_000);
  const router = useRouter();
  const { run } = useAct();
  return (
    <>
      <div className="ca-row sp"><span className="ca-small">{v.data ? `${v.data.unread} unread` : ""}</span><button className="ca-btn l sm" onClick={() => run(async () => { await post({ op: "read", id: "all" }); await v.reload(); onRead(); }, "All marked read")}>Mark all read</button></div>
      <div style={{ marginTop: 6 }}><Chips items={[{ key: "", label: "All" }, ...NOTIFY_CATEGORIES]} value={cat} onChange={setCat} /></div>
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : v.data.rows.length === 0 ? <Empty>No notifications.</Empty> : (
        <div className="ca-list" style={{ marginTop: 8 }}>
          {v.data.rows.map((n: any) => (
            <button key={n.id} className="ca-item" style={{ textAlign: "left", width: "100%", opacity: n.readAt ? 0.65 : 1, color: "inherit" }} onClick={async () => { if (!n.readAt) { await post({ op: "read", id: n.id }).catch(() => null); onRead(); } if (n.href) router.push(n.href); }}>
              <div className="t"><span>{!n.readAt && "● "}{n.title}</span><span className="ca-small">{ago(n.createdAt)}</span></div>
              <div className="s"><Tag>{NOTIFY_CATEGORIES.find((c) => c.key === n.category)?.label ?? n.category}</Tag>{n.body}</div>
            </button>
          ))}
        </div>
      )}
      {void me}
    </>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function Settings({ me, theme, setTheme }: { me: Me; theme: string; setTheme: (t: "auto" | "dark" | "light") => void }) {
  const toast = useToast();
  const admin = isAdmin(me);
  const v = useView(admin ? "settings" : null);
  const sessions = useView(me.role === "owner" ? "sessions" : null);
  const [s, setS] = useState<any>(null);
  useEffect(() => { if (v.data) setS(v.data.crm); }, [v.data]);
  const { busy, run } = useAct();
  const num = (k: string) => (e: { target: { value: string } }) => setS({ ...s, [k]: Number(e.target.value) });
  const wsum = s ? Object.values(s.weights as Record<string, number>).reduce((x, y) => x + Number(y), 0) : 0;
  return (
    <>
      <div className="ca-card">
        <h2>App</h2>
        <label className="f">Theme</label>
        <Chips items={[{ key: "auto", label: "Phone setting" }, { key: "light", label: "Light" }, { key: "dark", label: "Dark" }]} value={theme} onChange={(k) => setTheme(k as "auto")} />
        <div className="ca-row" style={{ marginTop: 12 }}>
          <button className="ca-btn o" onClick={async () => toast(await enablePush())}>Turn on notifications</button>
          <a className="ca-btn l" href="/downloads/vishwaship-crm.apk">Download Android app</a>
        </div>
        <p className="ca-small">Each notification type (new lead, follow-up, WhatsApp, escalation…) has its own sound in the Android app; you can change sounds in the phone&apos;s notification settings.</p>
        <form action={crmLogout} style={{ marginTop: 10 }}><button className="ca-btn l">Log out</button></form>
      </div>
      {admin && !s && <Loading err={v.err} />}
      {admin && s && (
        <div className="ca-card">
          <h2>CRM rules (admin)</h2>
          <div className="ca-grid">
            <div><label className="f">Inactivity alert (min)</label><input type="number" value={s.inactivityMinutes} onChange={num("inactivityMinutes")} /></div>
            <div><label className="f">Work starts</label><input type="time" value={s.workStart} onChange={(e) => setS({ ...s, workStart: e.target.value })} /></div>
            <div><label className="f">Work ends</label><input type="time" value={s.workEnd} onChange={(e) => setS({ ...s, workEnd: e.target.value })} /></div>
            <div><label className="f">Daily report hour (IST, 0 = off)</label><input type="number" value={s.dailyReportHour} onChange={num("dailyReportHour")} /></div>
          </div>
          <label className="f">Working days</label>
          <div className="ca-chips">{DAYS.map((d, i) => <button key={d} className={`ca-chip ${s.workDays.includes(i) ? "on" : ""}`} onClick={() => setS({ ...s, workDays: s.workDays.includes(i) ? s.workDays.filter((x: number) => x !== i) : [...s.workDays, i].sort() })}>{d}</button>)}</div>
          <label className="f">Holidays (YYYY-MM-DD, comma separated)</label>
          <input value={s.holidays.join(", ")} onChange={(e) => setS({ ...s, holidays: e.target.value.split(/[,\s]+/).filter(Boolean) })} />
          <h3>Response SLAs</h3>
          <div className="ca-grid">
            <div><label className="f">First WhatsApp (min)</label><input type="number" value={s.slaFirstWhatsapp} onChange={num("slaFirstWhatsapp")} /></div>
            <div><label className="f">First call (min)</label><input type="number" value={s.slaFirstCall} onChange={num("slaFirstCall")} /></div>
            <div><label className="f">Reply to customer (min)</label><input type="number" value={s.slaReply} onChange={num("slaReply")} /></div>
            <div><label className="f">Quotation (hours)</label><input type="number" value={s.slaQuoteHours} onChange={num("slaQuoteHours")} /></div>
          </div>
          <h3>Escalation</h3>
          <div className="ca-grid">
            <div><label className="f">Manager after (min)</label><input type="number" value={s.escManagerMin} onChange={num("escManagerMin")} /></div>
            <div><label className="f">Admin after (min)</label><input type="number" value={s.escAdminMin} onChange={num("escAdminMin")} /></div>
            <div><label className="f">Suggest reassign after (h)</label><input type="number" value={s.escReassignHours} onChange={num("escReassignHours")} /></div>
            <div><label className="f">Flag follow-up moved (times)</label><input type="number" value={s.rescheduleFlag} onChange={num("rescheduleFlag")} /></div>
          </div>
          <h3>Scorecard weights <span className={wsum === 100 ? "ca-small" : "ca-err"} style={{ padding: "2px 6px" }}>total {wsum}/100</span></h3>
          <div className="ca-grid">{SCORE_KEYS.map((k) => <div key={k.key}><label className="f">{k.label}</label><input type="number" value={s.weights[k.key]} onChange={(e) => setS({ ...s, weights: { ...s.weights, [k.key]: Number(e.target.value) } })} /></div>)}</div>
          <label className="f">Disclosure shown to employees</label>
          <textarea value={s.disclosure} onChange={(e) => setS({ ...s, disclosure: e.target.value })} rows={4} />
          <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy || wsum !== 100} onClick={() => run(async () => { setS(await post({ op: "settings", crm: s })); }, "Settings saved")}>Save rules</button>
          <p className="ca-small">Lead assignment rules, contact plan messages and commission stay in the website&apos;s Sales360 settings (unchanged).</p>
        </div>
      )}
      {me.role === "owner" && (
        <div className="ca-card">
          <h2>Signed-in staff devices</h2>
          {!sessions.data ? <Loading err={sessions.err} /> : sessions.data.length === 0 ? <Empty>None.</Empty> : sessions.data.map((x: any) => (
            <div key={x.id} className="ca-row sp" style={{ padding: "5px 0", borderBottom: "1px solid var(--ca-line)" }}>
              <span><b>{x.name}</b><br /><span className="ca-small">since {fmtT(x.createdAt)} · until {fmtT(x.expiresAt)} · {(x.ua ?? "").slice(0, 50)}</span></span>
              {x.userId !== me.id && <button className="ca-btn l sm" disabled={busy} onClick={() => confirm(`Sign ${x.name} out of every device?`) && run(async () => { await post({ op: "revoke_sessions", userId: x.userId }); await sessions.reload(); }, "Signed out")}>Log out</button>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
