"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { s3post } from "@/components/sales360/S360Client";
import { ExcelBar } from "@/components/sales360/SimpleCrm";
import { useCrmEnv } from "@/components/sales360/crm-env";
import type { ClientMessage } from "@/lib/client-crm";

/** Forms of a customer account's own CRM. Every rule is checked again on the server (server/client-crm/api.ts). */
type M = { ok: boolean; text: string } | null;
function useOp() {
  const env = useCrmEnv(), router = useRouter();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState<M>(null);
  const run = async (body: Record<string, unknown>, after?: () => void) => {
    setBusy(true); setMsg(null);
    const r = await s3post(body, env.api).catch(() => ({ ok: false, message: "No internet: not saved, try again" }));
    setBusy(false); setMsg({ ok: r.ok, text: r.message });
    if (r.ok) { after?.(); router.refresh(); }
    return r.ok;
  };
  return { busy, msg, setMsg, run };
}
const Msg = ({ m }: { m: M }) => (m ? <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role={m.ok ? "status" : "alert"}>{m.text}</p> : null);
const F = ({ label, children }: { label: string; children: React.ReactNode }) => <label className="cc-f"><span>{label}</span>{children}</label>;
const val = (f: HTMLFormElement) => Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, String(v).trim()]));

/** Under the list: a new lead by hand, and Excel for the owner and managers. */
export function ClientTools({ manager }: { manager: boolean }) {
  const { busy, msg, setMsg, run } = useOp(), router = useRouter();
  return (
    <div className="cc-tools">
      <details className="sc-tools" id="add">
        <summary>➕ Add a lead</summary>
        <form className="cc-form" onSubmit={async (e) => { e.preventDefault(); const f = e.currentTarget; await run({ op: "add_lead", ...val(f) }, () => f.reset()); }}>
          <F label="Name"><input className="input" name="name" required maxLength={120} /></F>
          <F label="Mobile"><input className="input" name="mobile" required inputMode="tel" maxLength={15} /></F>
          <F label="City"><input className="input" name="city" maxLength={80} /></F>
          <F label="What they want"><input className="input" name="interest" maxLength={300} /></F>
          <F label="Came from"><select className="input" name="source" defaultValue="call"><option value="call">Phone call</option><option value="whatsapp">WhatsApp</option><option value="website">Website</option><option value="referral">Referral</option><option value="manual">Other</option></select></F>
          <F label="Note"><input className="input" name="note" maxLength={1000} /></F>
          <button className="s3-btn pri" disabled={busy}>Add lead</button>
        </form>
      </details>
      {manager && <details className="sc-tools"><summary>📄 Excel: download, change, upload</summary>
        <p className="sc-note">Download the file, fill “Move to”, “Assign to” or “New note”, and upload it. New leads: add rows with a Name and Mobile and leave the Key empty.</p>
        <ExcelBar onDone={(text, ok) => { setMsg({ ok, text }); if (ok) router.refresh(); }} />
      </details>}
      <Msg m={msg} />
    </div>
  );
}

export function ProfileForm({ id, v }: { id: string; v: Record<"name" | "mobile" | "email" | "city" | "company" | "interest", string> }) {
  const { busy, msg, run } = useOp();
  return (
    <form className="cc-form" onSubmit={(e) => { e.preventDefault(); void run({ op: "profile", id, ...val(e.currentTarget) }); }}>
      <F label="Name"><input className="input" name="name" defaultValue={v.name} required maxLength={120} /></F>
      <F label="Mobile"><input className="input" name="mobile" defaultValue={v.mobile} inputMode="tel" maxLength={15} /></F>
      <F label="Email"><input className="input" name="email" defaultValue={v.email} maxLength={120} /></F>
      <F label="City"><input className="input" name="city" defaultValue={v.city} maxLength={80} /></F>
      <F label="Company"><input className="input" name="company" defaultValue={v.company} maxLength={120} /></F>
      <F label="What they want"><input className="input" name="interest" defaultValue={v.interest} maxLength={300} /></F>
      <button className="s3-btn pri" disabled={busy}>Save details</button>
      <Msg m={msg} />
    </form>
  );
}

export type Bubble = { id: string; out: boolean; body: string; at: string; by: string; status: string; error: string };
/** The lead's WhatsApp chat on the account's own connected number. New messages show by themselves. */
export function Chat({ id, rows, open, templates, tplError }: { id: string; rows: Bubble[]; open: boolean; templates: Array<{ name: string; body: string }>; tplError: string }) {
  const { busy, msg, run } = useOp(), router = useRouter();
  const [text, setText] = useState(""), [tpl, setTpl] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 20_000); return () => clearInterval(t); }, [router]);
  useEffect(() => { const b = end.current?.parentElement; if (b) b.scrollTop = b.scrollHeight; }, [rows.length]);
  return (
    <>
      <div className="cc-chat">
        {!rows.length && <p className="s3-muted">No messages on your connected number yet.</p>}
        {rows.map((r) => <div key={r.id} className={`cc-b ${r.out ? "out" : ""}`}>{r.body}<small>{[r.at, r.by, r.status].filter(Boolean).join(" · ")}</small>{r.error && <small className="cc-bad">{r.error}</small>}</div>)}
        <div ref={end} />
      </div>
      {open ? (
        <form className="cc-send" onSubmit={async (e) => { e.preventDefault(); await run({ op: "wa_send", id, text }, () => setText("")); }}>
          <textarea className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} placeholder="Type a message" aria-label="WhatsApp message" />
          <button className="s3-btn pri" disabled={busy || !text.trim()}>Send</button>
        </form>
      ) : <>
        <p className="sc-note">WhatsApp allows free text only within 24 hours of the customer&apos;s last message. Now you can send one of your approved templates.</p>
        {tplError ? <p className="s3-msg err">{tplError}</p> : templates.length ? (
          <div className="cc-send">
            <select className="input" value={tpl} onChange={(e) => setTpl(e.target.value)} aria-label="Approved template"><option value="">Pick a template…</option>{templates.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}</select>
            <button className="s3-btn pri" disabled={busy || !tpl} onClick={() => run({ op: "wa_send", id, template: tpl }, () => setTpl(""))}>Send template</button>
          </div>
        ) : <p className="s3-muted">No approved template on your WhatsApp account yet. Make one in Meta → WhatsApp Manager → Message templates.</p>}
        {tpl && <p className="cc-prev">{templates.find((t) => t.name === tpl)?.body}</p>}
      </>}
      <Msg m={msg} />
    </>
  );
}
export function ChatToLead({ mobile }: { mobile: string }) {
  const { busy, msg, run } = useOp();
  return <><button className="s3-btn sm" disabled={busy} onClick={() => run({ op: "chat_to_lead", mobile })}>➕ Add as lead</button><Msg m={msg} /></>;
}

// ---------------- staff ----------------
export type StaffRow = { id: string; name: string; mobile: string; email: string; role: string; getsLeads: boolean; active: boolean; open: number };
export function Team({ rows, loginUrl, autoAssign }: { rows: StaffRow[]; loginUrl: string; autoAssign: boolean }) {
  const { busy, msg, run } = useOp();
  const [pw, setPw] = useState<string | null>(null), [ask, setAsk] = useState<string | null>(null);
  return (
    <>
      <Msg m={msg} />
      <section className="s3-card">
        <h2>New leads</h2>
        <label className="cc-check"><input type="checkbox" checked={autoAssign} disabled={busy} onChange={(e) => run({ op: "settings", autoAssign: e.target.checked })} /> <span><b>Give new leads automatically</b><small>One by one to the staff ticked “Gets new leads” below. Off: they wait in Ready to Assign.</small></span></label>
      </section>
      <section className="s3-card">
        <h2>Your sales staff</h2>
        <p className="s3-muted">Staff sign in at <b className="cc-url">{loginUrl}</b> with their mobile number and password. They see only this CRM: never your orders, wallet or KYC.</p>
        {!rows.length && <p className="sc-empty">No staff yet. Add the first one below.</p>}
        <div className="cc-staff">
          {rows.map((s) => (
            <article key={s.id} className={s.active ? "" : "off"}>
              <header><b>{s.name}</b><span className={`s3-pill ${s.active ? "green" : "grey"}`}>{s.active ? "Active" : "Switched off"}</span></header>
              <p className="s3-muted">{[s.mobile, s.email, `${s.open} open leads`].filter(Boolean).join(" · ")}</p>
              {s.active && <>
                <label className="cc-f"><span>Work</span><select className="input" value={s.role} disabled={busy} onChange={(e) => run({ op: "staff_edit", id: s.id, role: e.target.value })}><option value="executive">Salesman: only their own leads</option><option value="manager">Sales manager: all leads, gives them out</option></select></label>
                <label className="cc-check"><input type="checkbox" checked={s.getsLeads} disabled={busy} onChange={(e) => run({ op: "staff_edit", id: s.id, getsLeads: e.target.checked })} /> <span>Gets new leads automatically</span></label>
              </>}
              <div className="cc-row">
                {s.active && <button className="s3-btn sm" onClick={() => setPw(pw === s.id ? null : s.id)}>New password</button>}
                {!s.active ? <button className="s3-btn sm" disabled={busy} onClick={() => run({ op: "staff_active", id: s.id, active: true })}>Switch on</button>
                  : ask === s.id ? <><button className="s3-btn sm cc-red" disabled={busy} onClick={() => run({ op: "staff_active", id: s.id, active: false }, () => setAsk(null))}>Yes, switch off</button><button className="s3-btn sm" onClick={() => setAsk(null)}>No</button></>
                  : <button className="s3-btn sm" onClick={() => setAsk(s.id)}>Switch off</button>}
              </div>
              {ask === s.id && <p className="s3-muted">They are signed out at once, and their open leads go back to Ready to Assign.</p>}
              {pw === s.id && <form className="cc-row" onSubmit={(e) => { e.preventDefault(); void run({ op: "staff_edit", id: s.id, ...val(e.currentTarget) }, () => setPw(null)); }}><input className="input" name="password" type="text" minLength={8} required autoComplete="off" placeholder="New password (8 or more)" aria-label="New password" /><button className="s3-btn sm pri" disabled={busy}>Save</button></form>}
            </article>
          ))}
        </div>
      </section>
      <section className="s3-card">
        <h2>Add a staff member</h2>
        <form className="cc-form" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; void run({ op: "staff_add", ...val(f) }, () => f.reset()); }}>
          <F label="Name"><input className="input" name="name" required maxLength={80} /></F>
          <F label="Mobile (their login)"><input className="input" name="mobile" required inputMode="tel" maxLength={15} /></F>
          <F label="Email (optional)"><input className="input" name="email" type="email" maxLength={120} /></F>
          <F label="Work"><select className="input" name="role"><option value="executive">Salesman</option><option value="manager">Sales manager</option></select></F>
          <F label="Password (8 or more)"><input className="input" name="password" type="text" minLength={8} required autoComplete="off" /></F>
          <button className="s3-btn pri" disabled={busy}>Add staff member</button>
        </form>
      </section>
    </>
  );
}
export function PasswordForm() {
  const { busy, msg, run } = useOp();
  return (
    <form className="cc-form" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; void run({ op: "password", ...val(f) }, () => f.reset()); }}>
      <F label="Old password"><input className="input" name="old" type="password" required autoComplete="current-password" /></F>
      <F label="New password (8 or more)"><input className="input" name="password" type="password" minLength={8} required autoComplete="new-password" /></F>
      <button className="s3-btn pri" disabled={busy}>Change password</button><Msg m={msg} />
    </form>
  );
}

// ---------------- connections ----------------
export type Conn = { name: string; state: "ok" | "wait" | "bad"; line: string } | null;
const Status = ({ c }: { c: NonNullable<Conn> }) => <p className={`cc-status ${c.state}`}><b>{c.state === "ok" ? "✅" : c.state === "bad" ? "⚠️" : "⏳"} {c.name}</b><span>{c.line}</span></p>;
function Off({ kind, run, busy }: { kind: "meta" | "whatsapp"; run: ReturnType<typeof useOp>["run"]; busy: boolean }) {
  const [ask, setAsk] = useState(false);
  return ask ? <span className="cc-row"><button className="s3-btn sm cc-red" disabled={busy} onClick={() => run({ op: "disconnect", kind }, () => setAsk(false))}>Yes, disconnect</button><button className="s3-btn sm" onClick={() => setAsk(false)}>No</button></span> : <button className="s3-btn sm" onClick={() => setAsk(true)}>Disconnect</button>;
}
export function MetaConnect({ conn, facebook, pages }: { conn: Conn; facebook: boolean; pages: Array<{ id: string; name: string }> }) {
  const { busy, msg, run } = useOp();
  return (
    <section className="s3-card" id="meta">
      <h2>Facebook / Instagram ad leads</h2>
      {conn ? <><Status c={conn} /><div className="cc-row"><button className="s3-btn sm" disabled={busy} onClick={() => run({ op: "meta_sync" })}>Check for new leads now</button><Off kind="meta" run={run} busy={busy} /></div></>
        : <p className="s3-muted">Connect your Page: everyone who fills your ad&apos;s lead form comes here as a lead, with their answers.</p>}
      {pages.length > 0 && <><p><b>Choose your Page</b></p><div className="cc-row">{pages.map((p) => <button key={p.id} className="s3-btn" disabled={busy} onClick={() => run({ op: "meta_page", pageId: p.id })}>{p.name}</button>)}</div></>}
      {facebook && <p><a className="s3-btn pri" href="/api/portal/crm/meta/">Connect with Facebook</a></p>}
      <details open={!conn && !facebook && !pages.length} className="cc-how"><summary>{conn ? "Connect another Page or a new token" : "Connect with your own Meta access token"}</summary>
        <ol>
          <li>Open <b>business.facebook.com → Settings → Users → System users</b> and add one (Admin).</li>
          <li>Give it your <b>Page</b> (full control) and your own <b>Meta app</b>. No app yet? Make one at developers.facebook.com, type Business.</li>
          <li>Press <b>Generate token</b>, choose the app, Expiration <b>Never</b>, and tick: leads_retrieval, pages_show_list, pages_read_engagement, pages_manage_ads, pages_manage_metadata, ads_management.</li>
          <li>Copy your <b>Page ID</b> (Page → About → Page transparency) and paste both here.</li>
        </ol>
        <form className="cc-form" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; void run({ op: "meta_connect", ...val(f) }, () => f.reset()); }}>
          <F label="Page ID"><input className="input" name="pageId" required inputMode="numeric" autoComplete="off" /></F>
          <F label="Access token"><input className="input" name="token" type="password" required autoComplete="off" /></F>
          <button className="s3-btn pri" disabled={busy}>{busy ? "Checking with Meta…" : "Check and connect"}</button>
        </form>
      </details>
      <Msg m={msg} />
    </section>
  );
}
export function WhatsAppConnect({ conn, hook }: { conn: Conn; hook: { url: string; verifyToken: string } | null }) {
  const { busy, msg, run } = useOp();
  return (
    <section className="s3-card" id="whatsapp">
      <h2>Your WhatsApp Business number</h2>
      <p className="s3-muted">The WhatsApp button on every lead already opens the chat on your own phone: nothing to connect. Connect a WhatsApp <b>Cloud API</b> number only if you want to send and receive messages inside this CRM.</p>
      {conn && <><Status c={conn} /><Off kind="whatsapp" run={run} busy={busy} /></>}
      {hook && <div className="cc-hook"><b>Step 2: messages coming in</b><p>Meta → your app → WhatsApp → Configuration → Webhook. Paste these two, press Verify and save, then subscribe to <b>messages</b>.</p>
        <span>Callback URL</span><code>{hook.url}</code><span>Verify token</span><code>{hook.verifyToken}</code></div>}
      <details className="cc-how"><summary>{conn ? "Change the number or the token" : "Connect a Cloud API number"}</summary>
        <ol>
          <li>In your Meta app add <b>WhatsApp</b> and your number. A number used in the WhatsApp phone app must follow Meta&apos;s steps first.</li>
          <li>From <b>WhatsApp → API setup</b> copy the Phone number ID and the WhatsApp Business Account ID.</li>
          <li>Make a permanent token for a system user with whatsapp_business_messaging and whatsapp_business_management.</li>
          <li>App secret: <b>App settings → Basic</b>. Meta charges you directly for messages; add a payment method there.</li>
        </ol>
        <form className="cc-form" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; void run({ op: "wa_connect", ...val(f) }, () => f.reset()); }}>
          <F label="Phone number ID"><input className="input" name="phoneNumberId" required inputMode="numeric" autoComplete="off" /></F>
          <F label="WhatsApp Business Account ID"><input className="input" name="wabaId" required inputMode="numeric" autoComplete="off" /></F>
          <F label="Permanent access token"><input className="input" name="token" type="password" required autoComplete="off" /></F>
          <F label="App secret"><input className="input" name="appSecret" type="password" required autoComplete="off" /></F>
          <button className="s3-btn pri" disabled={busy}>{busy ? "Checking with Meta…" : "Check and connect"}</button>
        </form>
      </details>
      <Msg m={msg} />
    </section>
  );
}
export function MessagesForm({ list }: { list: ClientMessage[] }) {
  const { busy, msg, run } = useOp();
  const [v, setV] = useState(list);
  const edit = (i: number, k: "label" | "text", x: string) => setV(v.map((m, j) => (j === i ? { ...m, [k]: x } : m)));
  return (
    <section className="s3-card">
      <h2>Ready WhatsApp messages</h2>
      <p className="s3-muted">{"{name}"} becomes the lead&apos;s name and {"{business}"} your business name.</p>
      {v.map((m, i) => <div key={m.key} className="cc-msg"><input className="input" value={m.label} maxLength={40} onChange={(e) => edit(i, "label", e.target.value)} aria-label="Message name" /><textarea className="input" rows={4} value={m.text} maxLength={1500} onChange={(e) => edit(i, "text", e.target.value)} aria-label={m.label} />{v.length > 1 && <button className="s3-btn sm" onClick={() => setV(v.filter((_, j) => j !== i))}>Remove</button>}</div>)}
      <div className="cc-row">{v.length < 6 && <button className="s3-btn" onClick={() => setV([...v, { key: `m${Date.now()}`, label: "New message", text: "" }])}>+ Add a message</button>}
        <button className="s3-btn pri" disabled={busy || v.some((m) => !m.label.trim() || !m.text.trim())} onClick={() => run({ op: "settings", messages: v })}>Save messages</button></div>
      <Msg m={msg} />
    </section>
  );
}
