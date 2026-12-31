"use client";
import Link from "next/link";
import { Bell, PhoneCall, Search, Send, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { CALL_BOX, SOLVED_BOX, SUPPORT_BOXES, type SupportBox, supportBox, type TeamBox } from "@/lib/support-boxes";

import { ringCall, unlockSound } from "./call-ring";
import { type ShareBox, SupportShare } from "./SupportShare";
import { listTime } from "./ui";

/**
 * Admin → Support Chat, first screen (owner 2026-12-31): every open ticket sorted into boxes, like the Simple CRM. A box
 * opens its tickets in the same WhatsApp-like chat. The owner and managers choose here who works each box.
 */
type Person = { id: string; name: string };
const teamLabel = (b: TeamBox) => (b === "call" ? CALL_BOX.label : supportBox(b).label);
type Overview = { call: { open: number; since: string | null; people: Person[] }; solved: { n: number; today: number }; boxes: Array<{ key: SupportBox; open: number; waiting: number; mine: number; people: Person[] }>; total: number; mine: number; staff?: Person[] };
const URL_ = "/api/admin/support-chat/boxes/";
const to = (b: string) => `/admin/support-chat/?b=${b}`;

export function SupportBoxes({ onSearch }: { onSearch: (q: string) => void }) {
  const [d, setD] = useState<Overview | null>(null);
  const [err, setErr] = useState(false);
  const [team, setTeam] = useState<TeamBox | null>(null);
  const [share, setShare] = useState<ShareBox | null>(null);
  const closeShare = useCallback(() => setShare(null), []);
  const load = useCallback(async () => {
    try {
      const r = await fetch(URL_, { cache: "no-store" });
      if (!r.ok) throw new Error();
      setD(await r.json()); setErr(false);
    } catch { setErr(true); }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000);
    return () => clearInterval(t);
  }, [load]);

  if (!d) return <p className="wa-empty" role="status">{err ? "Could not load the boxes. Trying again…" : "Loading…"}</p>;
  return (
    <div className="sb">
      <form className="sb-search" role="search" onSubmit={(e) => { e.preventDefault(); const q = String(new FormData(e.currentTarget).get("q") ?? "").trim(); if (q) onSearch(q); }}>
        <Search size={17} aria-hidden /><input name="q" type="search" placeholder="Search AWB, order, ticket ID or customer in all boxes" aria-label="Search all tickets" maxLength={60} />
      </form>
      <div className="sb-top">
        <Link href={to("all")} className="sb-pill">All open tickets <b>{d.total}</b></Link>
        <Link href={to("mine")} className="sb-pill">Given to me <b>{d.mine}</b></Link>
        {d.total > 0 && <button type="button" className="sb-pill" onClick={() => setShare("all")}><Send size={15} aria-hidden /> Send AWBs to partners</button>}
        <button type="button" className="sb-pill" onClick={() => { unlockSound(); setTimeout(() => ringCall(new Date(), true), 150); }}><Bell size={15} aria-hidden /> Test the ring</button>
      </div>
      <div className="sc-boxes sb-grid">
        <div className="sb-cell">
          <Link href={to("call")} className={`sc-box sb-call${d.call.open ? " now" : ""}`}>
            <b><PhoneCall size={20} aria-hidden /> {d.call.open}</b><span>{CALL_BOX.label}</span><small>{CALL_BOX.hint}</small>
            {d.call.since && <small className="sb-wait">Waiting since {listTime(d.call.since)}</small>}
          </Link>
          {d.staff
            ? <button type="button" className="sb-team" onClick={() => setTeam("call")}><Users size={14} aria-hidden /> <span>{d.call.people.length ? d.call.people.map((p) => p.name).join(", ") : "Whole support team"}</span></button>
            : <p className="sb-team"><Users size={14} aria-hidden /> <span>{d.call.people.length ? d.call.people.map((p) => p.name).join(", ") : "Whole support team"}</span></p>}
        </div>
        {d.boxes.map((c) => {
          const b = supportBox(c.key);
          return (
            <div key={c.key} className="sb-cell">
              <Link href={to(c.key)} className={`sc-box ${b.tone}`}>
                <b>{c.open}</b><span>{b.label}</span><small>{b.hint}</small>
                {c.waiting > 0 && <small className="sb-wait">{c.waiting} waiting for our reply</small>}
              </Link>
              {d.staff
                ? <button type="button" className="sb-team" onClick={() => setTeam(c.key)}><Users size={14} aria-hidden /> <span>{c.people.length ? c.people.map((p) => p.name).join(", ") : "Choose team"}</span></button>
                : <p className="sb-team"><Users size={14} aria-hidden /> <span>{c.people.length ? c.people.map((p) => p.name).join(", ") : "Whole team"}</span></p>}
              {c.open > 0 && <button type="button" className="sb-team sb-share" onClick={() => setShare(c.key)} aria-label={`Send ${b.label} to partners`}><Send size={14} aria-hidden /> <span>Send to partner</span></button>}
            </div>
          );
        })}
        <div className="sb-cell">
          <Link href={to("solved")} className={`sc-box ${SOLVED_BOX.tone}`}><b>{d.solved.n}</b><span>{SOLVED_BOX.label}</span><small>{SOLVED_BOX.hint}</small>{d.solved.today > 0 && <small>{d.solved.today} today</small>}</Link>
        </div>
      </div>
      {share && <SupportShare box={share} onClose={closeShare} />}
      {team && d.staff && <TeamDialog box={team} staff={d.staff} now={team === "call" ? d.call.people : d.boxes.find((b) => b.key === team)?.people ?? []} onClose={() => setTeam(null)} onSaved={() => { setTeam(null); void load(); }} />}
    </div>
  );
}

function TeamDialog({ box, staff, now, onClose, onSaved }: { box: TeamBox; staff: Person[]; now: Person[]; onClose: () => void; onSaved: () => void }) {
  const [on, setOn] = useState<string[]>(now.map((p) => p.id));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; document.addEventListener("keydown", k); return () => document.removeEventListener("keydown", k); }, [onClose]);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ box, people: on }) });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? "Not saved. Try again.");
      onSaved();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="sb-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sb-dlg" role="dialog" aria-modal="true" aria-label={`Team for ${teamLabel(box)}`}>
        <h2>{teamLabel(box)}: team</h2>
        <p>{box === "call" ? "Their phones and computers ring for every urgent call, and whoever is free calls. Nobody chosen: the owner and everybody who answers tickets." : "Its tickets are shared out between these people, the one with the fewest open tickets gets the next. A salesman sees only the boxes chosen for them."}</p>
        <div className="sb-people">
          {staff.map((p) => <label key={p.id}><input type="checkbox" checked={on.includes(p.id)} onChange={(e) => setOn((l) => (e.target.checked ? [...l, p.id] : l.filter((x) => x !== p.id)))} /> {p.name}</label>)}
          {!staff.length && <p>No staff yet. Add people in Staff &amp; Roles.</p>}
        </div>
        {err && <p className="wa-err" role="alert">{err}</p>}
        <div className="sb-acts"><button type="button" className="wai-btn" onClick={onClose}>Cancel</button><button type="button" className="wai-btn green" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save team"}</button></div>
      </div>
    </div>
  );
}

/** On an open ticket: its box and its person. A box chosen here is never changed by the machine again. */
export function PlaceTicket({ id, box, assignedTo, staff, canWrite, limited, onDone }: { id: string; box: string; assignedTo: string | null; staff: Person[]; canWrite: boolean; limited: boolean; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (body: { box?: string; assignedTo?: string | null }) => {
    setErr(null); setBusy(true);
    try {
      const r = await fetch(`/api/admin/support-chat/${id}/place/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? "Not saved. Try again.");
      onDone();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="sb-place">
      <label>Box<select value={box} disabled={!canWrite || busy} onChange={(e) => void save({ box: e.target.value })}>{SUPPORT_BOXES.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}</select></label>
      {!limited && <label>Given to<select value={assignedTo ?? ""} disabled={!canWrite || busy} onChange={(e) => void save({ assignedTo: e.target.value || null })}>
        <option value="">Nobody</option>
        {assignedTo && !staff.some((p) => p.id === assignedTo) && <option value={assignedTo}>Former staff</option>}
        {staff.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>}
      {err && <p className="wa-err" role="alert">{err}</p>}
    </div>
  );
}
