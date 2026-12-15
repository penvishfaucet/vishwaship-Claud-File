"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Bell } from "lucide-react";
import { WORK_STATUSES } from "@/lib/crm-app";
import { CrmLink, Sheet, ToastHost, get, post, useToast } from "./ui";
import { playSound } from "./push";

/**
 * Sits in the Sales360 header: my status (self-reported), CRM notifications with their sounds, the presence heartbeat,
 * and the one-time "what is recorded" notice for the sales team.
 */
export function S360Host({ owner }: { owner: boolean }) { return <ToastHost><Host owner={owner} /></ToastHost>; }

const DOT: Record<string, string> = { orange: "#f39a2b", blue: "#3a7be0", grey: "#9aa7c0" };
function Host({ owner }: { owner: boolean }) {
  const path = usePathname() ?? "";
  const toast = useToast();
  const [info, setInfo] = useState<any>(null);
  const [unread, setUnread] = useState(0);
  const [sheet, setSheet] = useState(false);
  const lastInput = useRef(Date.now());
  const load = useCallback(async () => { try { const d = await get("me"); setInfo(d); setUnread(d.unread); } catch { /* header only */ } }, []);
  useEffect(() => { void load(); }, [load]);

  const leadId = path.match(/\/sales360\/lead\/([^/]+)/)?.[1] ?? "";
  useEffect(() => {
    const mark = () => { lastInput.current = Date.now(); };
    const evs = ["pointerdown", "keydown", "scroll", "touchstart"] as const;
    evs.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    const beat = async () => {
      if (document.visibilityState !== "visible") return;
      try { const r = await post({ op: "heartbeat", active: Date.now() - lastInput.current < 2 * 60_000, path: location.pathname.slice(0, 200), leadId }); if (typeof r.unread === "number") setUnread(r.unread); } catch { /* offline */ }
    };
    void beat();
    const t = setInterval(beat, 60_000);
    document.addEventListener("visibilitychange", beat);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", beat); evs.forEach((e) => window.removeEventListener(e, mark)); };
  }, [leadId]);

  // "Call" tapped on a lead page: note that the dialer was opened (never counted as a call)
  useEffect(() => {
    if (!leadId) return;
    const on = (e: MouseEvent) => { if ((e.target as HTMLElement | null)?.closest?.('a[href^="tel:"]')) void post({ op: "dial", id: leadId }).catch(() => null); };
    document.addEventListener("click", on);
    return () => document.removeEventListener("click", on);
  }, [leadId]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => null);
    const on = (e: MessageEvent) => {
      if (e.data?.type !== "crm-push") return;
      playSound(e.data.category);
      toast(`${e.data.title}${e.data.body ? ` — ${e.data.body}` : ""}`);
      setUnread((n) => n + 1);
    };
    navigator.serviceWorker.addEventListener("message", on);
    return () => navigator.serviceWorker.removeEventListener("message", on);
  }, [toast]);

  const st = WORK_STATUSES.find((s) => s.key === info?.status);
  return (
    <div className="ca ca-host">
      <button className="s3-btn" onClick={() => setSheet(true)} title="Your status (you choose it)"><span className="ca-dot" style={{ background: DOT[st?.tone ?? ""] ?? "#19b37b" }} />{st?.label ?? "Available"}</button>
      <CrmLink className="s3-btn" href="/crm/bell/" aria-label={`CRM notifications${unread ? `, ${unread} unread` : ""}`}><Bell size={17} aria-hidden />{unread > 0 && <span className="s3-unread">{unread > 99 ? "99+" : unread}</span>}</CrmLink>
      {sheet && <StatusSheet current={info?.status ?? "available"} onClose={() => setSheet(false)} onSaved={() => { setSheet(false); void load(); }} />}
      {!owner && info && !info.accepted && (
        <div className="ca-sheet-bg"><div className="ca-sheet" role="dialog" aria-label="Before you start">
          <h2>Before you start</h2>
          <p style={{ whiteSpace: "pre-wrap" }}>{info.disclosure}</p>
          <ul className="ca-muted" style={{ paddingLeft: 18 }}>
            <li>Recorded: sign-in time, time active in the CRM, leads you open, calls and messages you log, follow-ups, notes and the status you choose.</li>
            <li>Never recorded: microphone, camera, screen, location, your personal WhatsApp chats or other apps.</li>
            <li>Calls from your phone count only when you save what happened.</li>
          </ul>
          <button className="ca-btn o full" onClick={async () => { try { await post({ op: "accept_disclosure" }); } catch (e) { toast((e as Error).message); } void load(); }}>I understand — continue</button>
        </div></div>
      )}
    </div>
  );
}

function StatusSheet({ current, onClose, onSaved }: { current: string; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(current);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Sheet title="Your status" onClose={onClose}>
      <p className="ca-muted">Your manager sees this as self-reported. Calls and messages you log are shown separately.</p>
      <div className="ca-opts">{WORK_STATUSES.map((s) => <button key={s.key} className={`ca-opt ${v === s.key ? "on" : ""}`} onClick={() => setV(s.key)}>{s.label}</button>)}</div>
      <label className="f" htmlFor="ca-st-note">Note (optional)</label>
      <input id="ca-st-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Demo with Sharma Traders" />
      <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy} onClick={async () => {
        setBusy(true);
        try { await post({ op: "status", status: v, note }); onSaved(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
      }}>Save status</button>
    </Sheet>
  );
}
