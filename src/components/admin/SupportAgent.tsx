"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ISSUE_TYPES, MAILBOX_KINDS, PARTNERS, type AgentSettings } from "@/lib/support-agent";

/** Admin → Support Agent: drafts to approve, the AWB complaint form, settings, mailboxes and escalation contacts. */

type Msg = { ok: boolean; text: string } | null;
async function post(body: Record<string, unknown>): Promise<{ ok: boolean; text: string; data: Record<string, unknown> }> {
  try {
    const r = await fetch("/api/admin/support-agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown> & { message?: string; error?: { message?: string } };
    return { ok: r.ok, text: j.message ?? j.error?.message ?? (r.ok ? "Done" : "Failed"), data: j };
  } catch { return { ok: false, text: "Network error — try again", data: {} }; }
}
const Status = ({ m }: { m: Msg }) => (m ? <span className={`small ${m.ok ? "t-credit" : "t-debit"}`} role="status">{m.text}</span> : null);

// ------------------------------------------------------------------ draft card

export type DraftView = {
  id: string; kind: string; status: string; to: string; cc: string; subject: string; body: string; from: string | null;
  aiNote: string | null; error: string | null; language: string | null; ai: boolean; createdAt: string;
  context: string; href: string | null; files: string[];
};
const KIND_LABEL: Record<string, string> = { partner_email: "Complaint to courier partner", partner_update: "News for the courier partner", partner_followup: "Follow-up to courier partner", customer_reply: "Reply to customer ticket" };

/** Files on a message, opened in a new tab. */
export const MsgFiles = ({ id, files }: { id: string; files: string[] }) => (files.length ? (
  <span className="row wrap tiny" style={{ gap: 8 }}>Files: {files.map((n, i) => <a key={i} className="link" href={`/api/admin/support-agent/file/${id}?i=${i}`} target="_blank" rel="noreferrer">{n}</a>)}</span>
) : null);

export function DraftCard({ d, write, panel = false }: { d: DraftView; write: boolean; panel?: boolean }) {
  const router = useRouter();
  const [to, setTo] = useState(d.to), [cc, setCc] = useState(d.cc), [subject, setSubject] = useState(d.subject), [body, setBody] = useState(d.body);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  const partner = d.kind !== "customer_reply";
  const [ref, setRef] = useState("");
  async function copy() {
    try { await navigator.clipboard.writeText(body); setMsg({ ok: true, text: "Copied — paste it in the partner's panel" }); } catch { setMsg({ ok: false, text: "Could not copy: select the text and copy it" }); }
  }
  async function raised() {
    setBusy(true); setMsg(null);
    const r = await post({ op: "panel", id: d.id, partnerRef: ref });
    setMsg({ ok: r.ok, text: r.text }); setBusy(false);
    if (r.ok) router.refresh();
  }
  async function act(op: "send" | "discard") {
    if (op === "send" && partner && !confirm(`Send this mail from ${d.from ?? "your mailbox"} to ${to}?`)) return;
    setBusy(true); setMsg(null);
    const r = await post(op === "send" ? { op, id: d.id, ...(partner ? { to, cc, subject } : {}), body } : { op, id: d.id });
    setMsg({ ok: r.ok, text: op === "send" && r.ok ? "Sent" : r.text }); setBusy(false);
    if (r.ok) router.refresh();
  }
  return (
    <article className="card col" style={{ padding: 14, gap: 8 }} aria-label={KIND_LABEL[d.kind] ?? d.kind}>
      <div className="row between wrap" style={{ gap: 8 }}>
        <div><b>{KIND_LABEL[d.kind] ?? d.kind}</b> <span className="tiny muted">· {d.context}{d.language && d.kind === "customer_reply" ? ` · ${d.language}` : ""} · {d.createdAt}</span></div>
        <span className={`chip ${d.status === "failed" ? "c-failed" : "c-pending"}`}>{d.status === "failed" ? "Failed — check and send again" : d.ai ? "AI draft" : "Draft"}</span>
      </div>
      {d.aiNote && <p className="note small" style={{ margin: 0 }}>{d.aiNote}</p>}
      {d.error && <p className="small t-debit" style={{ margin: 0 }}>{d.error}</p>}
      {d.href && <a className="tiny link" href={d.href}>Open {d.kind === "customer_reply" ? "ticket" : "shipment"} →</a>}
      {partner && <>
        <p className="tiny muted" style={{ margin: 0 }}>From: <b>{d.from ?? "default mailbox"}</b></p>
        <div className="field"><label htmlFor={`to-${d.id}`}>To (comma separated)</label><input id={`to-${d.id}`} className="input" value={to} onChange={(e) => setTo(e.target.value)} disabled={!write} /></div>
        <div className="field"><label htmlFor={`cc-${d.id}`}>CC</label><input id={`cc-${d.id}`} className="input" value={cc} onChange={(e) => setCc(e.target.value)} disabled={!write} /></div>
        <div className="field"><label htmlFor={`su-${d.id}`}>Subject</label><input id={`su-${d.id}`} className="input" value={subject} onChange={(e) => setSubject(e.target.value)} disabled={!write} /></div>
      </>}
      <div className="field"><label htmlFor={`bo-${d.id}`}>{partner ? "Mail (English)" : "Reply to the customer"}</label><textarea id={`bo-${d.id}`} className="input" rows={partner ? 12 : 5} value={body} onChange={(e) => setBody(e.target.value)} disabled={!write} style={{ fontFamily: "inherit" }} /></div>
      <MsgFiles id={d.id} files={d.files} />
      {partner && panel && !to.trim() && <div className="note col" style={{ gap: 8, margin: 0 }}>
        <p className="small" style={{ margin: 0 }}><b>This partner takes tickets in their own panel.</b> Copy the text, raise the ticket there, then save it here. Later, paste their answer in Complaints and the customer gets it.</p>
        <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
          <button className="btn btn-sm btn-navy" type="button" onClick={copy}>Copy text</button>
          <input className="input" style={{ flex: "0 1 220px" }} aria-label="Partner's ticket number" placeholder="Their ticket number (optional)" maxLength={60} value={ref} onChange={(e) => setRef(e.target.value)} />
          <button className="btn btn-sm btn-orange" type="button" disabled={busy} onClick={raised}>Raised in partner&apos;s panel</button>
          {!write && <Status m={msg} />}
        </div>
      </div>}
      {write && <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
        <button className="btn btn-sm btn-orange" disabled={busy} onClick={() => act("send")}>{busy ? "Working…" : partner ? "Approve & send mail" : "Approve & post reply"}</button>
        <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act("discard")}>Discard</button>
        <Status m={msg} />
      </div>}
    </article>
  );
}

/** Takes one ticket a step further now: solves it, reminds the customer or courier, or says what our team must do. */
export function CarryTicket({ ticketId }: { ticketId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  async function go() {
    if (!confirm("Check this ticket now? The AI may write to the customer or the courier, or mark it Solved.")) return;
    setBusy(true); setMsg({ ok: true, text: "Checking… (up to a minute)" });
    const r = await post({ op: "carry_ticket", id: ticketId });
    setBusy(false); setMsg({ ok: r.ok, text: r.text }); router.refresh();
  }
  return <div className="row wrap" style={{ gap: 8, alignItems: "center" }}><button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={go}>{busy ? "Checking…" : "Check now"}</button><Status m={msg} /></div>;
}

/** On a ticket whose last word is the customer's: the AI writes the answer (and the courier mail when needed) as drafts to check. */
export function AnswerTicket({ ticketId }: { ticketId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  async function go() {
    setBusy(true); setMsg({ ok: true, text: "Reading the ticket and the tracking… (up to a minute)" });
    const r = await post({ op: "answer_ticket", id: ticketId });
    setBusy(false); setMsg({ ok: r.ok, text: r.text });
    if (r.ok) router.push("/admin/support-agent/?tab=drafts");
  }
  return <div className="row wrap" style={{ gap: 8, alignItems: "center" }}><button type="button" className="btn btn-sm btn-navy" disabled={busy} onClick={go}>{busy ? "Working…" : "Let the AI write the answer (you check it first)"}</button><Status m={msg} /></div>;
}

// ------------------------------------------------------------------ AWB complaint

export function ComplaintForm({ defaultAwb, aiOn }: { defaultAwb: string; aiOn: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true); setMsg({ ok: true, text: aiOn ? "Reading the tracking and writing the mail… (up to a minute)" : "Preparing the mail…" });
    const r = await post({ op: "complaint", awb: String(fd.get("awb") ?? ""), issueType: String(fd.get("issue") ?? ""), note: String(fd.get("note") ?? ""), useAi: fd.get("ai") === "on" });
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.text }); return; }
    router.push(`/admin/support-agent/?tab=drafts&focus=${String(r.data.messageId ?? "")}`);
    router.refresh();
  }
  return (
    <form className="card col" style={{ padding: 14, gap: 10, maxWidth: 720 }} onSubmit={submit}>
      <h2 style={{ margin: 0, fontSize: 17 }}>Raise a complaint with the courier partner</h2>
      <p className="small muted" style={{ margin: 0 }}>Enter the AWB and choose the problem. {aiOn ? "The AI reads the shipment's tracking and writes the English mail." : "A mail is prepared from the tracking record (switch on Claude AI in API Keys & Services for AI-written mails)."} You check it, edit it, and send it from your own email.</p>
      <div className="row wrap" style={{ gap: 10 }}>
        <div className="field" style={{ flex: "1 1 220px" }}><label htmlFor="c-awb">AWB / LR number</label><input id="c-awb" name="awb" className="input mono" defaultValue={defaultAwb} required minLength={4} maxLength={60} /></div>
        <div className="field" style={{ flex: "1 1 260px" }}><label htmlFor="c-issue">Issue</label>
          <select id="c-issue" name="issue" className="select" defaultValue="delivery_delayed">{ISSUE_TYPES.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}</select></div>
      </div>
      <div className="field"><label htmlFor="c-note">Your note (optional, Hindi or English)</label><textarea id="c-note" name="note" className="input" rows={3} maxLength={2000} placeholder="e.g. customer says delivery boy never came; new phone 98xxxxxx" /></div>
      {aiOn && <label className="check small"><input type="checkbox" name="ai" defaultChecked /> Let the AI write the mail</label>}
      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}><button className="btn btn-orange" disabled={busy}>{busy ? "Working…" : "Draft the mail"}</button><Status m={msg} /></div>
    </form>
  );
}

// ------------------------------------------------------------------ escalation actions

export function EscalationActions({ id, status }: { id: string; status: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const set = async (s: "resolved" | "closed" | "awaiting_reply") => { setBusy(true); await post({ op: "escalation_status", id, status: s }); setBusy(false); router.refresh(); };
  return (
    <span className="row wrap" style={{ gap: 4 }}>
      {status !== "resolved" && <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => set("resolved")}>Mark resolved</button>}
      {status !== "closed" && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => set("closed")}>Close</button>}
      {(status === "resolved" || status === "closed" || status === "replied") && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => set("awaiting_reply")}>Keep chasing</button>}
    </span>
  );
}

/** Paste what the partner answered in their panel (or on the phone): it is read and passed to the customer like a mail. */
export function PanelReply({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null), [text, setText] = useState("");
  async function save() {
    setBusy(true); setMsg({ ok: true, text: "Reading the answer…" });
    const r = await post({ op: "partner_reply", id, text });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? "Saved. If there is news, the customer's update is on the ticket (or in To approve)." : r.text });
    if (r.ok) { setText(""); router.refresh(); }
  }
  return (
    <div className="field"><label htmlFor={`pr-${id}`}>Partner answered in their panel? Paste it here</label>
      <textarea id={`pr-${id}`} className="input" rows={3} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} style={{ fontFamily: "inherit" }} />
      <div className="row wrap" style={{ gap: 8, alignItems: "center", marginTop: 6 }}><button className="btn btn-sm btn-orange" disabled={busy || text.trim().length < 3} onClick={save}>Save the answer</button><Status m={msg} /></div>
    </div>
  );
}

// ------------------------------------------------------------------ settings

export function AgentSettingsForm({ s, mailboxes, write, aiOn }: { s: AgentSettings; mailboxes: Array<{ id: string; email: string; ready: boolean }>; write: boolean; aiOn: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const mode = String(fd.get("mode"));
    if (fd.get("pm") === "digest" && s.partnerMails !== "digest" && !confirm("From now on every courier partner gets its mails once a day, one per category (Pickup, Delivery, RTO, Other). Start?")) return;
    if (fd.get("pm") === "each" && s.partnerMails !== "each" && !confirm("Every issue will be mailed to the partner on its own again, with reminders. Switch back?")) return;
    if (mode === "auto" && s.mode !== "auto" && !confirm("Fully automatic: the AI will reply to customers and mail courier partners without asking you. Switch on?")) return;
    setBusy(true);
    const r = await post({ op: "settings", enabled: fd.get("enabled") === "on", mode, senderEmail: String(fd.get("sender") ?? "").trim(),
      followUpHours: Number(fd.get("fh")), maxFollowUps: Number(fd.get("mf")), signature: String(fd.get("sig") ?? ""),
      customerAutoReply: fd.get("car") === "on", instantAck: fd.get("ack") === "on", dailyDigest: fd.get("dd") === "on", carry: fd.get("cr") === "on", pickupWatch: fd.get("pw") === "on", partnerMails: String(fd.get("pm")), digestAt: String(fd.get("da") ?? ""), urgentMails: fd.get("um") === "on",
      customerIds: Object.fromEntries(PARTNERS.map((p) => [p.key, String(fd.get(`ci-${p.key}`) ?? "").trim()]).filter(([, v]) => v)),
      accountEmails: Object.fromEntries(PARTNERS.map((p) => [p.key, String(fd.get(`ae-${p.key}`) ?? "").trim()]).filter(([, v]) => v)),
      teamEmails: String(fd.get("team") ?? ""), copyEmails: String(fd.get("copy") ?? ""), copyReplies: fd.get("cpr") === "on", ownerCallEmails: String(fd.get("ocall") ?? ""), knowledge: String(fd.get("kb") ?? "") });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? "Saved" : r.text }); if (r.ok) router.refresh();
  }
  return (
    <form className="card col" style={{ padding: 14, gap: 10 }} onSubmit={submit}>
      <h2 style={{ margin: 0, fontSize: 17 }}>Agent</h2>
      {!aiOn && <p className="note small" style={{ margin: 0 }}>Claude AI is not switched on yet: Admin → Settings → <a className="link" href="/admin/services/">API Keys &amp; Services</a> → Claude AI. Until then the agent cannot read tickets; the AWB complaint screen still works with a ready-made mail.</p>}
      <label className="check"><input type="checkbox" name="enabled" defaultChecked={s.enabled} disabled={!write} /> <b>Agent ON</b> — read new customer tickets, chase courier partners, read their replies</label>
      <fieldset className="col" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
        <legend className="small"><b>Customer tickets</b></legend>
        <label className="check small"><input type="checkbox" name="car" defaultChecked={s.customerAutoReply} disabled={!write} /> AI answers the customer <b>at once</b> on the ticket (formal, in the customer&apos;s language) — your team follows up</label>
        <label className="check small"><input type="checkbox" name="ack" defaultChecked={s.instantAck} disabled={!write} /> When the AI cannot answer (agent off / no key / Claude busy): send a formal &ldquo;we have received your ticket&rdquo; reply at once</label>
        <label className="check small"><input type="checkbox" name="cr" defaultChecked={s.carry} disabled={!write} /> <span><b>Carry every ticket to closed</b>: quiet tickets are checked daily with the latest tracking, the customer or courier is reminded, solved tickets are marked Solved and closed after 3 days. The rest show why they are still open.</span></label>
        <label className="check small"><input type="checkbox" name="pw" defaultChecked={s.pickupWatch} disabled={!write} /> <span><b>Not picked up in 8 hours</b>: the courier partner gets an urgent complaint by itself (9 AM to 8 PM), then reminders until the parcel is picked up. Bookings with a later pickup day count from 9 AM of that day.</span></label>
        <label className="check small"><input type="checkbox" name="dd" defaultChecked={s.dailyDigest} disabled={!write} /> Every morning at 9 AM: bell alert + email with all pending tickets</label>
      </fieldset>
      <div className="field"><label htmlFor="s-team">Team emails for new tickets and the 9 AM list <span className="tiny muted">(empty = every staff member who can reply to tickets)</span></label>
        <input id="s-team" name="team" className="input" defaultValue={s.teamEmails.join(", ")} placeholder="support@yourcompany.com, owner@gmail.com" disabled={!write} /></div>
      <div className="field"><label htmlFor="s-ocall">ज़रूरी ग्राहकों की मेल <span className="tiny muted">(सिर्फ़ जब ग्राहक को “हमारी टीम बताएगी” कहना पड़े, वह किसी से बात या कॉल माँगे, कॉल छूटे, या 1 घंटे तक जवाब न जाए। पिकअप और डिलीवरी की मेल कूरियर पार्टनर को जाती है; मेल में कॉल, WhatsApp और चैट के बटन होते हैं। खाली = बंद)</span></label>
        <input id="s-ocall" name="ocall" className="input" defaultValue={(s.ownerCallEmails ?? []).join(", ")} placeholder="owner@gmail.com" disabled={!write} /></div>
      <div className="field"><label htmlFor="s-copy">Copy (CC) to me <span className="tiny muted">(on every mail to a courier partner, and when a customer&apos;s ticket is received or solved)</span></label>
        <input id="s-copy" name="copy" className="input" defaultValue={(s.copyEmails ?? []).join(", ")} placeholder="owner@gmail.com, contact@yourcompany.com" disabled={!write} />
        <label className="check small" style={{ marginTop: 6 }}><input type="checkbox" name="cpr" defaultChecked={s.copyReplies} disabled={!write} /> Also on every reply mail to customers (many a day: each copy counts in the daily email limit)</label></div>
      <fieldset className="col" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
        <legend className="small"><b>Who sends courier complaints?</b></legend>
        <label className="check small"><input type="radio" name="mode" value="approve" defaultChecked={s.mode !== "auto"} disabled={!write} /> I approve every message (recommended) — the AI only drafts</label>
        <label className="check small"><input type="radio" name="mode" value="auto" defaultChecked={s.mode === "auto"} disabled={!write} /> Fully automatic — the AI sends replies and partner mails itself</label>
      </fieldset>
      <fieldset className="col" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
        <legend className="small"><b>Mails to courier partners</b></legend>
        <label className="check small"><input type="radio" name="pm" value="hold" defaultChecked={s.partnerMails === "hold"} disabled={!write} /> <span><b>Paused</b>: no automatic mail leaves. Every issue is saved and waits.</span></label>
        <label className="check small"><input type="radio" name="pm" value="digest" defaultChecked={s.partnerMails === "digest"} disabled={!write} /> <span><b>Once a day, one mail per category</b> (Pickup, Delivery, RTO, Other) to each partner, with everything still open at that moment. Look at it first: the Daily mail tab.</span></label>
        <label className="check small"><input type="radio" name="pm" value="each" defaultChecked={s.partnerMails === "each"} disabled={!write} /> One mail per issue at once, with reminders (the old way)</label>
        <div className="row wrap" style={{ gap: 10, alignItems: "center" }}><label className="small" htmlFor="s-da">Time of the daily mails (IST)</label><input id="s-da" name="da" type="time" className="input" style={{ width: 130 }} defaultValue={s.digestAt} disabled={!write} />
          <label className="check small"><input type="checkbox" name="um" defaultChecked={s.urgentMails} disabled={!write} /> With the daily mail: a cancellation before pickup and a QuickPost weight dispute (24 hours) still go at once</label></div>
      </fieldset>
      <div className="row wrap" style={{ gap: 10 }}>
        <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="s-mb">Send all partner mails from</label>
          <input id="s-mb" name="sender" type="email" list="s-mbs" className="input" defaultValue={s.senderEmail} placeholder="Default mailbox" disabled={!write} />
          <datalist id="s-mbs">{mailboxes.map((m) => <option key={m.id} value={m.email} />)}</datalist>
          {s.senderEmail && !mailboxes.some((m) => m.ready && m.email.toLowerCase() === s.senderEmail) && <span className="tiny t-debit">Not connected yet: add it under “Your mailboxes” with its App Password. Until then mails go from the default mailbox.</span>}</div>
        <div className="field" style={{ flex: "0 1 170px" }}><label htmlFor="s-fh">Follow up after (hours)</label><input id="s-fh" name="fh" type="number" min={4} max={168} className="input" defaultValue={s.followUpHours} disabled={!write} /></div>
        <div className="field" style={{ flex: "0 1 170px" }}><label htmlFor="s-mf">Follow-ups at most <span className="tiny muted">(pickup, delivery, return: at least 10)</span></label><input id="s-mf" name="mf" type="number" min={0} max={5} className="input" defaultValue={s.maxFollowUps} disabled={!write} /></div>
      </div>
      <details>
        <summary className="small"><b>Our account with each partner</b> (registered email, account name / customer ID) <span className="tiny muted">({new Set([...Object.keys(s.accountEmails ?? {}), ...Object.keys(s.customerIds ?? {})]).size} saved)</span></summary>
        <p className="tiny muted" style={{ margin: "6px 0" }}>Written in every mail to that partner, so they find our account. Second box: the name or customer ID our account has in their panel.</p>
        <div className="row wrap" style={{ gap: 10 }}>{PARTNERS.map((p) => <div key={p.key} className="field" style={{ flex: "1 1 220px" }}><label htmlFor={`ae-${p.key}`}>{p.label}</label><input id={`ae-${p.key}`} name={`ae-${p.key}`} type="email" className="input" placeholder="Registered email" defaultValue={s.accountEmails?.[p.key] ?? ""} disabled={!write} />
          <input name={`ci-${p.key}`} aria-label={`${p.label} account name or customer ID`} maxLength={80} className="input" style={{ marginTop: 4 }} placeholder="Account name / customer ID" defaultValue={s.customerIds?.[p.key] ?? ""} disabled={!write} /></div>)}</div>
      </details>
      <div className="field"><label htmlFor="s-kb">What the AI knows about Vishwaship <span className="tiny muted">(it answers customers only from this, their account and the shipment record — keep it true and up to date)</span></label>
        <textarea id="s-kb" name="kb" className="input" rows={10} maxLength={8000} defaultValue={s.knowledge} disabled={!write} /></div>
      <div className="field"><label htmlFor="s-sig">Signature under partner mails</label><textarea id="s-sig" name="sig" className="input" rows={3} maxLength={600} defaultValue={s.signature} disabled={!write} /></div>
      {write && <div className="row" style={{ gap: 8, alignItems: "center" }}><button className="btn btn-orange btn-sm" disabled={busy}>Save</button><Status m={msg} /></div>}
    </form>
  );
}

// ------------------------------------------------------------------ mailboxes

export type MailboxView = { id: string; label: string; email: string; displayName: string; kind: string; smtpHost: string | null; smtpPort: number | null; imapHost: string | null; imapPort: number | null; username: string | null;
  isDefault: boolean; active: boolean; hasPassword: boolean; lastTestOk: boolean | null; lastTestMessage: string | null; imapError: string | null; imapCheckedAt: string | null };

export function MailboxCard({ m, write }: { m: MailboxView | null; write: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState(m?.kind ?? "gmail");
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null), [open, setOpen] = useState(!m);
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const g = (k: string) => String(fd.get(k) ?? "");
    setBusy(true);
    const r = await post({ op: "mailbox_save", id: m?.id ?? null, label: g("label"), email: g("email"), displayName: g("dn"), kind, password: g("pw") || undefined, username: g("user") || undefined,
      ...(kind === "smtp" ? { smtpHost: g("sh"), smtpPort: Number(g("sp")) || 465, imapHost: g("ih") || undefined, imapPort: Number(g("ip")) || 993 } : {}) });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? "Saved — now Test connection" : r.text });
    if (r.ok) { if (!m) (e.target as HTMLFormElement).reset(); router.refresh(); }
  }
  const op = async (body: Record<string, unknown>) => { setBusy(true); setMsg(null); const r = await post(body); setBusy(false); setMsg({ ok: r.ok, text: r.text }); router.refresh(); };
  return (
    <section className="card col" style={{ padding: 14, gap: 8 }}>
      {m ? (
        <div className="row between wrap" style={{ gap: 8 }}>
          <div><b>{m.email}</b> <span className="tiny muted">· {m.label} · {m.kind === "gmail" ? "Gmail" : m.smtpHost}</span>{m.isDefault && <span className="chip c-active" style={{ marginLeft: 6 }}>Default</span>}{!m.active && <span className="chip c-draft" style={{ marginLeft: 6 }}>Off</span>}</div>
          <span className={`chip ${m.lastTestOk ? "c-active" : m.lastTestOk === false ? "c-failed" : "c-pending"}`}>{m.lastTestOk ? "Connected" : m.lastTestOk === false ? "Test failed" : "Not tested"}</span>
        </div>
      ) : <h3 style={{ margin: 0, fontSize: 15 }}>Add a mailbox</h3>}
      {m?.lastTestMessage && <p className="tiny muted" style={{ margin: 0 }}>{m.lastTestMessage}</p>}
      {m?.imapError && <p className="tiny t-debit" style={{ margin: 0 }}>Reading replies failed: {m.imapError}</p>}
      {m && write && <div className="row wrap" style={{ gap: 6 }}>
        <button className="btn btn-sm btn-navy" disabled={busy} onClick={() => op({ op: "mailbox_test", id: m.id })}>Test connection</button>
        {!m.isDefault && <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => op({ op: "mailbox_default", id: m.id })}>Make default</button>}
        <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => op({ op: "mailbox_active", id: m.id, active: !m.active })}>{m.active ? "Switch off" : "Switch on"}</button>
        <button className="btn btn-sm btn-ghost" onClick={() => setOpen((x) => !x)}>{open ? "Hide" : "Edit"}</button>
      </div>}
      {open && write && (
        <form className="col" style={{ gap: 8 }} onSubmit={save}>
          <div className="row wrap" style={{ gap: 10 }}>
            <div className="field" style={{ flex: "1 1 220px" }}><label htmlFor={`mk-${m?.id ?? "n"}`}>Type</label>
              <select id={`mk-${m?.id ?? "n"}`} className="select" value={kind} onChange={(e) => setKind(e.target.value)}>{MAILBOX_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></div>
            <div className="field" style={{ flex: "1 1 220px" }}><label htmlFor={`me-${m?.id ?? "n"}`}>Email address</label><input id={`me-${m?.id ?? "n"}`} name="email" type="email" className="input" defaultValue={m?.email} required /></div>
            <div className="field" style={{ flex: "1 1 180px" }}><label htmlFor={`md-${m?.id ?? "n"}`}>Name shown to the partner</label><input id={`md-${m?.id ?? "n"}`} name="dn" className="input" defaultValue={m?.displayName ?? "Vishwaship Escalations"} /></div>
            <div className="field" style={{ flex: "1 1 160px" }}><label htmlFor={`ml-${m?.id ?? "n"}`}>Label (for you)</label><input id={`ml-${m?.id ?? "n"}`} name="label" className="input" defaultValue={m?.label ?? "Owner Gmail"} /></div>
          </div>
          {kind === "smtp" && <div className="row wrap" style={{ gap: 10 }}>
            <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor={`sh-${m?.id ?? "n"}`}>SMTP server</label><input id={`sh-${m?.id ?? "n"}`} name="sh" className="input" defaultValue={m?.smtpHost ?? ""} placeholder="smtp.hostinger.com" /></div>
            <div className="field" style={{ flex: "0 1 100px" }}><label htmlFor={`sp-${m?.id ?? "n"}`}>Port</label><input id={`sp-${m?.id ?? "n"}`} name="sp" type="number" className="input" defaultValue={m?.smtpPort ?? 465} /></div>
            <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor={`ih-${m?.id ?? "n"}`}>IMAP server (to read replies)</label><input id={`ih-${m?.id ?? "n"}`} name="ih" className="input" defaultValue={m?.imapHost ?? ""} placeholder="imap.hostinger.com" /></div>
            <div className="field" style={{ flex: "0 1 100px" }}><label htmlFor={`ip-${m?.id ?? "n"}`}>Port</label><input id={`ip-${m?.id ?? "n"}`} name="ip" type="number" className="input" defaultValue={m?.imapPort ?? 993} /></div>
            <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor={`us-${m?.id ?? "n"}`}>Username (if not the email)</label><input id={`us-${m?.id ?? "n"}`} name="user" className="input" defaultValue={m?.username ?? ""} /></div>
          </div>}
          <div className="field"><label htmlFor={`pw-${m?.id ?? "n"}`}>{kind === "gmail" ? "Google App Password (16 letters)" : "Password"}{m?.hasPassword ? " — saved; type only to replace" : ""}</label>
            <input id={`pw-${m?.id ?? "n"}`} name="pw" type="password" autoComplete="new-password" className="input" placeholder={m?.hasPassword ? "••••••••" : ""} /></div>
          {kind === "gmail" && <p className="tiny muted" style={{ margin: 0 }}>Gmail: Google Account → Security → turn on 2-Step Verification → App passwords → create one named “Vishwaship” → paste the 16 letters here. Your normal Gmail password will not work. Mails then go out from your own Gmail and appear in its Sent folder; partner replies are read from its Inbox.</p>}
          <div className="row" style={{ gap: 8, alignItems: "center" }}><button className="btn btn-sm btn-orange" disabled={busy}>{m ? "Save changes" : "Add mailbox"}</button><Status m={msg} /></div>
        </form>
      )}
      {!open && <Status m={msg} />}
    </section>
  );
}

// ------------------------------------------------------------------ escalation contacts

export type ContactView = { id: string; provider: string; carrierCode: string; to: string; cc: string; note: string | null };

export function ContactsEditor({ rows, carriers, write }: { rows: ContactView[]; carriers: Array<{ code: string; name: string }>; write: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    const r = await post({ op: "contact_save", provider: String(fd.get("p")), carrierCode: String(fd.get("c") ?? ""), to: String(fd.get("to") ?? ""), cc: String(fd.get("cc") ?? ""), note: String(fd.get("n") ?? "") });
    setBusy(false); setMsg({ ok: r.ok, text: r.ok ? "Saved" : r.text });
    if (r.ok) { (e.target as HTMLFormElement).reset(); router.refresh(); }
  }
  const del = async (id: string) => { if (!confirm("Remove these addresses?")) return; await post({ op: "contact_delete", id }); router.refresh(); };
  const pl = (k: string) => PARTNERS.find((p) => p.key === k)?.label ?? k;
  return (
    <section className="card col" style={{ padding: 14, gap: 10 }}>
      <h2 style={{ margin: 0, fontSize: 17 }}>Escalation contacts</h2>
      <p className="small muted" style={{ margin: 0 }}>Where complaints go: the courier partner&apos;s escalation / support emails (ask your account manager). Leave “Courier” empty for all couriers of that partner, or add a courier for its own addresses (e.g. Shipmozo + Delhivery). CCs of both are added.</p>
      <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Partner</th><th>Courier</th><th>To</th><th>CC</th><th>Note</th>{write && <th />}</tr></thead><tbody>
        {rows.length === 0 && <tr><td colSpan={6} className="small muted">No addresses yet. Add the first one below.</td></tr>}
        {rows.map((r) => <tr key={r.id}><td>{pl(r.provider)}</td><td>{r.carrierCode === "*" ? "All couriers" : r.carrierCode}</td><td className="small">{r.to}</td><td className="small">{r.cc || "—"}</td><td className="small">{r.note ?? ""}</td>{write && <td><button className="btn btn-sm btn-ghost" onClick={() => del(r.id)}>Remove</button></td>}</tr>)}
      </tbody></table></div>
      {write && <form className="row wrap" style={{ gap: 10, alignItems: "end" }} onSubmit={save}>
        <div className="field" style={{ flex: "0 1 170px" }}><label htmlFor="ct-p">Partner</label><select id="ct-p" name="p" className="select">{PARTNERS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></div>
        <div className="field" style={{ flex: "0 1 170px" }}><label htmlFor="ct-c">Courier (optional)</label><input id="ct-c" name="c" className="input" list="ct-carriers" placeholder="All couriers" /><datalist id="ct-carriers">{carriers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</datalist></div>
        <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="ct-to">To</label><input id="ct-to" name="to" className="input" placeholder="escalation@partner.com" required /></div>
        <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="ct-cc">CC</label><input id="ct-cc" name="cc" className="input" placeholder="kam@partner.com, ops@partner.com" /></div>
        <div className="field" style={{ flex: "1 1 160px" }}><label htmlFor="ct-n">Note</label><input id="ct-n" name="n" className="input" placeholder="Account manager: …" /></div>
        <button className="btn btn-sm btn-orange" disabled={busy}>Save</button><Status m={msg} />
      </form>}
    </section>
  );
}
