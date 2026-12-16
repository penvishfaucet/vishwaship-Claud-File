"use client";
import Link from "next/link";
import { useState } from "react";
import { MessageCircle, Phone, Play } from "lucide-react";
import { type Me, fmtT, isAdmin, post, useToast, useView } from "@/components/crm-app/ui";
import type { LeadCardData } from "@/server/crm2/flow";
import type { FollowUpData } from "@/server/crm2/work";
import { flowPost, useFlow } from "./api";
import { RescheduleSheet } from "./LeadFlow";

const TABS = [["overdue", "Overdue"], ["today", "Today"], ["tomorrow", "Tomorrow"], ["upcoming", "Upcoming"], ["completed", "Completed"]] as const;
/** Follow-ups: missed ones stay in Overdue until they are worked or moved with a reason. */
export function FollowUpsScreen({ me, tab: first }: { me: Me; tab: string }) {
  const toast = useToast();
  const [tab, setTab] = useState<string>(TABS.some(([k]) => k === first) ? first : "today");
  const [user, setUser] = useState("");
  const [move, setMove] = useState<LeadCardData | null>(null);
  const people = useView(isAdmin(me) ? "people" : null);
  const { data: d, err, reload } = useFlow<FollowUpData>("followups", { tab, user }, 60_000);
  return (
    <div className="c2">
      <div className="c2-row sp"><h2 className="c2-h">Follow-ups</h2><Link className="c2-btn o" href="/admin/sales360/work/?cat=followups"><Play size={16} aria-hidden fill="currentColor" /> Start Follow-ups</Link></div>
      <div className="c2-chips scroll" role="tablist">{TABS.map(([k, t]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`c2-chip ${tab === k ? "on" : ""} ${k === "overdue" && d?.counts.overdue ? "red" : ""}`} onClick={() => setTab(k)}>{t}{d && k !== "completed" ? ` (${d.counts[k]})` : ""}</button>)}</div>
      {people.data && <select aria-label="Salesperson" value={user} onChange={(e) => setUser(e.target.value)}><option value="">Everyone</option>{(people.data as Array<{ id: string; name: string }>).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      {!d ? <p className="c2-mut">{err ?? "Loading…"} {err && <button className="c2-btn sm" onClick={() => void reload()}>Try again</button>}</p> : tab === "completed" ? (
        d.done.length ? d.done.map((x, i) => <Link key={i} className="c2-card c2-link0" href={`/admin/sales360/lead/${x.leadId}/`}><div className="c2-row sp"><b>{x.name}</b><span className="c2-mut">{fmtT(x.at)}</span></div><p className="c2-mut">{x.text}{isAdmin(me) && x.by ? ` · ${x.by}` : ""}</p></Link>) : <p className="c2-empty">No completed follow-ups yet.</p>
      ) : d.rows.length ? d.rows.map((r) => (
        <article key={r.id} className={`c2-card ${r.overdue ? "late" : ""}`}>
          <Link className="c2-link0" href={`/admin/sales360/lead/${r.id}/`}>
            <div className="c2-row sp"><b className="c2-name">{r.name}</b><b className={r.overdue ? "c2-red" : ""}>{r.when}</b></div>
            {r.company && <p className="c2-mut">{r.company}</p>}
            <p className="c2-pills"><span className={`c2-pill ${r.lifeTone}`}>{r.lifeLabel}</span>{r.result && <span className="c2-pill grey">{r.result}</span>}{isAdmin(me) && <span className="c2-pill grey">{r.owner}</span>}</p>
            {(r.why || r.talk) && <p className="c2-talk two">{r.why || r.talk}</p>}
            {r.next && <p className="c2-nexts"><b>Next:</b> {r.next}</p>}
          </Link>
          <div className="c2-three">
            {r.tel && <a className="c2-btn n" href={r.tel} onClick={() => void post({ op: "dial", id: r.id }).catch(() => null)}><Phone size={16} aria-hidden /> Call</a>}
            {r.wa && <a className="c2-btn g" href={r.wa} target="_blank" rel="noopener noreferrer" onClick={() => void flowPost({ op: "message", id: r.id, kind: "chat", state: "opened" }, true).catch(() => null)}><MessageCircle size={16} aria-hidden /> WhatsApp</a>}
            <button type="button" className="c2-btn" onClick={() => setMove(r)}>Reschedule</button>
          </div>
        </article>
      )) : <p className="c2-empty">{tab === "overdue" ? "Nothing overdue. Well done!" : "No follow-ups here."}</p>}
      {move && <RescheduleSheet id={move.id} name={move.name} onClose={() => setMove(null)} onSaved={() => { setMove(null); toast("New time saved"); void reload(); }} />}
    </div>
  );
}
