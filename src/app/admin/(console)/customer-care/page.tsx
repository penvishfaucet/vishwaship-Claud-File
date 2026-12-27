import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { CareRefresh } from "@/components/admin/CareRefresh";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { calledBack, careAddresses, careBoard, careSettings, saveCareSettings } from "@/server/care/line";
import { activeService } from "@/server/integrations/services";
import { CARE_PHRASES, CARE_TOPICS, type CarePhrase, type CareTopic, careTopicLabel, cleanCareSettings, MAX_AGENTS } from "@/lib/care-line";

export const dynamic = "force-dynamic";
export const metadata = { title: "Customer Care — Vishwaship Admin" };

async function back(fd: FormData) {
  "use server";
  const s = await requireStaff("tickets.write");
  await calledBack(String(fd.get("id")), s.userId, String(fd.get("note") ?? ""));
  revalidatePath("/admin/customer-care/");
}
async function save(fd: FormData) {
  "use server";
  const s = await requireStaff("integrations.write");
  const g = (k: string) => String(fd.get(k) ?? "");
  const typed = Array.from({ length: MAX_AGENTS }, (_, i) => ({ name: g(`name${i}`), mobile: g(`mobile${i}`), topics: fd.getAll(`topics${i}`).map(String) as CareTopic[] })).filter((a) => a.name.trim() || a.mobile.trim());
  const r = await saveCareSettings({
    agents: typed,
    from: g("from"), to: g("to"), days: fd.getAll("days").map(Number), ringSeconds: Number(g("ring")), record: fd.get("record") === "on",
    phrases: Object.fromEntries(CARE_PHRASES.map((p) => [p.key, g(`p_${p.key}`)])) as Record<CarePhrase, string>,
  }, s.userId);
  redirect(`/admin/customer-care/?saved=${r.voice}${cleanCareSettings({ agents: typed }).agents.length < typed.length ? "&bad=1" : ""}`);
}

const SAVED: Record<string, string> = {
  music: "सेव हो गया। संदेश धुन वाली रिकॉर्डिंग में सुनाई देंगे।",
  sarvam: "सेव हो गया। बदले हुए संदेश Sarvam की आवाज़ में बन गए।",
  vobiz: "सेव हो गया। Sarvam चालू नहीं है, इसलिए बदले हुए संदेश Vobiz की अपनी हिंदी आवाज़ में सुनाई देंगे।",
  failed: "सेव हो गया, पर Sarvam से आवाज़ नहीं बनी। तब तक Vobiz की अपनी आवाज़ सुनाई देगी।",
};
const DAYS = ["रवि", "सोम", "मंगल", "बुध", "गुरु", "शुक्र", "शनि"];
const when = (d: Date | null) => d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—";
const STATE: Record<string, { label: string; cls: string }> = { live: { label: "चल रही है", cls: "c-pending" }, answered: { label: "बात हुई", cls: "c-active" }, missed: { label: "छूटी", cls: "c-failed" } };

/** Customer care phone line (owner 2026-12-27): missed calls to return, all calls, and its settings. */
export default async function CustomerCare({ searchParams }: { searchParams: Promise<{ saved?: string; bad?: string }> }) {
  const st = await requireStaff("tickets.read");
  const write = can(st.role, "tickets.write"), admin = can(st.role, "integrations.write");
  const [{ saved, bad }, set, board, vobiz] = await Promise.all([searchParams, careSettings(), careBoard(), activeService("vobiz")]);
  const url = careAddresses(set);
  const who = (c: (typeof board.recent)[number]) => c.orgId ? <Link className="link-navy" href={`/admin/customers/${c.orgId}/`}>{c.name}</Link> : c.name ?? "नया नंबर";
  const tel = (m: string) => m ? <a className="link-navy b" href={`tel:+91${m}`}>{m}</a> : "नंबर छिपा है";
  return (
    <>
      <CareRefresh />
      <div className="page-h"><div><h1>कस्टमर केयर कॉल</h1><p className="small muted" style={{ margin: "4px 0 0" }}>आज: {board.today.answered} पर बात हुई · {board.today.missed} छूटी · {board.today.live} चल रही है</p></div></div>
      {saved && SAVED[saved] && <p className="note small mb12" role="status">{SAVED[saved]}</p>}
      {bad && <p className="note small mb12" role="alert">कोई मोबाइल नंबर सही नहीं था या दो बार लिखा था, इसलिए वह व्यक्ति नहीं जुड़ा। 10 अंक का मोबाइल डालें।</p>}
      {!vobiz && <p className="note small mb12">फ़ोन लाइन अभी नहीं जुड़ी है: Admin → API Keys &amp; Services → Vobiz।</p>}
      {!set.agents.length && <p className="note small mb12">कॉल उठाने वाला कोई नहीं जोड़ा है। नीचे सेटिंग में नाम और मोबाइल डालें।</p>}
      <section className="card p0">
        <h2 className="b small card-h" style={{ margin: 0 }}>इन्हें वापस कॉल करें ({board.waiting.length})</h2>
        {!board.waiting.length ? <p className="small muted" style={{ padding: 16 }}>कोई कॉल बाकी नहीं है।</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>कब आई</th><th>कौन</th><th>मोबाइल</th><th>किस बारे में</th><th /></tr></thead>
            <tbody>{board.waiting.map((c) => (
              <tr key={c.id}>
                <td className="small">{when(c.startedAt)}{c.closed && <div className="tiny muted">ऑफिस बंद था</div>}</td>
                <td className="small">{who(c)}</td><td className="small">{tel(c.mobile)}</td><td className="small">{careTopicLabel(c.topic)}</td>
                <td>{write && <form action={back} className="row wrap" style={{ gap: 6 }}>
                  <input type="hidden" name="id" value={c.id} />
                  <label className="sr-only" htmlFor={`n-${c.id}`}>क्या बात हुई</label><input id={`n-${c.id}`} className="input" name="note" maxLength={300} placeholder="क्या बात हुई" style={{ minWidth: 160 }} />
                  <button className="btn btn-sm btn-orange">बात हो गई</button>
                </form>}</td>
              </tr>))}</tbody></table></div>)}
      </section>
      <section className="card p0 mt16">
        <h2 className="b small card-h" style={{ margin: 0 }}>पिछली 50 कॉल</h2>
        {!board.recent.length ? <p className="small muted" style={{ padding: 16 }}>अभी कोई कॉल नहीं आई।</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>कब</th><th>नतीजा</th><th>कौन</th><th>मोबाइल</th><th>किस बारे में</th><th>किसने उठाई</th><th>रिकॉर्डिंग</th></tr></thead>
            <tbody>{board.recent.map((c) => (
              <tr key={c.id}>
                <td className="small">{when(c.startedAt)}{!!c.seconds && <div className="tiny muted">{Math.floor(c.seconds / 60)}:{String(c.seconds % 60).padStart(2, "0")} मिनट</div>}</td>
                <td><span className={`chip ${STATE[c.status]?.cls ?? "c-draft"}`}>{STATE[c.status]?.label ?? c.status}</span>{c.backAt && <div className="tiny muted">{c.backNote ?? "वापस कॉल हो गई"}</div>}</td>
                <td className="small">{who(c)}</td><td className="small">{tel(c.mobile)}</td><td className="small">{careTopicLabel(c.topic)}</td><td className="small">{c.agent ?? "—"}</td>
                <td>{c.recordUrl ? <audio controls preload="none" src={`/api/admin/care-line/recording/${c.id}/`} style={{ height: 34, maxWidth: 220 }} /> : "—"}</td>
              </tr>))}</tbody></table></div>)}
      </section>
      {admin && <section className="card mt16" style={{ padding: 16 }}>
        <h2 className="b" style={{ margin: "0 0 4px", fontSize: 16 }}>सेटिंग</h2>
        <form action={save}>
          <p className="small muted" style={{ margin: "0 0 10px" }}>कॉल इसी क्रम में जाएगी: पहला न उठाए तो दूसरा। कोई काम न चुनें तो उस व्यक्ति के पास हर तरह की कॉल जाएगी।</p>
          {Array.from({ length: MAX_AGENTS }, (_, i) => { const a = set.agents[i]; return (
            <div key={`${i}-${a?.mobile ?? ""}`} className="row wrap" style={{ gap: 10, marginBottom: 10, alignItems: "center" }}>
              <input className="input" name={`name${i}`} aria-label={`व्यक्ति ${i + 1} का नाम`} placeholder={`${i + 1}. नाम`} defaultValue={a?.name} maxLength={40} style={{ maxWidth: 190 }} />
              <input className="input" name={`mobile${i}`} aria-label={`व्यक्ति ${i + 1} का मोबाइल`} placeholder="मोबाइल" inputMode="tel" defaultValue={a?.mobile} maxLength={16} style={{ maxWidth: 170 }} />
              {CARE_TOPICS.map((t) => <label key={t.key} className="small"><input type="checkbox" name={`topics${i}`} value={t.key} defaultChecked={a?.topics.includes(t.key)} /> {t.label}</label>)}
            </div>); })}
          <div className="row wrap" style={{ gap: 14, margin: "14px 0", alignItems: "end" }}>
            <div className="field"><label htmlFor="from">ऑफिस खुलता है</label><input id="from" className="input" type="time" name="from" defaultValue={set.from} required /></div>
            <div className="field"><label htmlFor="to">बंद होता है</label><input id="to" className="input" type="time" name="to" defaultValue={set.to} required /></div>
            <div className="field"><label htmlFor="ring">हर फ़ोन कितने सेकंड बजे</label><input id="ring" className="input" type="number" min={10} max={45} name="ring" defaultValue={set.ringSeconds} required /></div>
          </div>
          <div className="row wrap" style={{ gap: 12, marginBottom: 12 }}>{DAYS.map((d, i) => <label key={d} className="small"><input type="checkbox" name="days" value={i} defaultChecked={set.days.includes(i)} /> {d}</label>)}</div>
          <label className="small"><input type="checkbox" name="record" defaultChecked={set.record} /> कॉल रिकॉर्ड करें (कॉल करने वाले को बताया जाता है)</label>
          <details style={{ margin: "14px 0" }}><summary className="small b" style={{ cursor: "pointer" }}>सुनाई देने वाले संदेश बदलें</summary>
            <p className="small muted">इन संदेशों के पीछे हल्की धुन बजती है। जो संदेश आप बदलेंगे, वह बिना धुन के कंप्यूटर की आवाज़ में सुनाई देगा।</p>
            {CARE_PHRASES.map((p) => <div className="field mt16" key={p.key}><label htmlFor={`p_${p.key}`}>{p.label}</label><textarea id={`p_${p.key}`} className="input" name={`p_${p.key}`} rows={2} maxLength={500} defaultValue={set.phrases[p.key]} /></div>)}
          </details>
          <button className="btn btn-orange">सेव करें</button>
        </form>
        <details style={{ marginTop: 16 }}><summary className="small b" style={{ cursor: "pointer" }}>Vobiz में डालने वाले पते</summary>
          <p className="small muted">Vobiz → Applications में नई application बनाएँ, ये दोनों पते डालें (method: POST), फिर अपना नंबर उससे जोड़ें। ये पते किसी को न दें।</p>
          <div className="field"><label htmlFor="u1">Answer URL</label><input id="u1" className="input mono" readOnly value={url.answer} /></div>
          <div className="field mt16"><label htmlFor="u2">Hangup URL</label><input id="u2" className="input mono" readOnly value={url.hangup} /></div>
        </details>
      </section>}
    </>
  );
}
