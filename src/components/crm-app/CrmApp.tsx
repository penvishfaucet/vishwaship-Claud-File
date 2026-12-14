"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Bell, BarChart3, Home, LayoutGrid, ListChecks, MessageCircle, Search, Users, Clock } from "lucide-react";
import { WORK_STATUSES } from "@/lib/crm-app";
import { type Me, Sheet, ToastHost, get, isAdmin, post, useToast } from "./ui";
import { AdminHome, ExecHome, WorkMode } from "./Home";
import { LeadList } from "./Leads";
import { LeadWorkspace } from "./Lead";
import { LiveTeam, Profile, Attendance, Timeline } from "./Team";
import { ReportList, ReportView, DailyReport, Leaderboard } from "./Reports";
import { BellScreen, Commitments, Followups, Inbox, Chat, Meetings, More, Negligence, Remarks, Settings } from "./More";

/**
 * Vishwaship CRM — one client app for every screen under /crm/. The server decides what each person may see; this
 * file only routes, keeps the presence heartbeat, and plays the notification sounds.
 */
export function CrmApp({ me }: { me: Me }) {
  return <ToastHost><Shell me={me} /></ToastHost>;
}

function Shell({ me }: { me: Me }) {
  const path = usePathname() ?? "/crm/";
  const sp = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const seg = path.replace(/^\/crm\/?/, "").split("/").filter(Boolean);
  const admin = isAdmin(me);
  const [info, setInfo] = useState<any>(null);
  const [unread, setUnread] = useState(0);
  const [statusSheet, setStatusSheet] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, setTheme] = useState<"auto" | "dark" | "light">("auto");
  const lastInput = useRef(Date.now());

  useEffect(() => { const t = localStorage.getItem("ca-theme"); if (t === "dark" || t === "light") setTheme(t); }, []);
  const loadMe = useCallback(async () => { try { const d = await get("me"); setInfo(d); setUnread(d.unread); } catch { /* shown by screens */ } }, []);
  useEffect(() => { void loadMe(); }, [loadMe]);

  // presence heartbeat: only CRM screen activity, every minute while the app is open (never mic, camera or screen)
  const leadId = seg[0] === "lead" ? seg[1] ?? "" : "";
  useEffect(() => {
    const mark = () => { lastInput.current = Date.now(); };
    ["pointerdown", "keydown", "scroll", "touchstart"].forEach((e) => window.addEventListener(e, mark, { passive: true }));
    const beat = async () => {
      const active = document.visibilityState === "visible" && Date.now() - lastInput.current < 2 * 60_000;
      try { const r = await post({ op: "heartbeat", active, path: location.pathname.slice(0, 200), leadId }); if (typeof r.unread === "number") setUnread(r.unread); } catch { /* offline */ }
    };
    void beat();
    const t = setInterval(beat, 60_000);
    const vis = () => { if (document.visibilityState === "visible") void beat(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); ["pointerdown", "keydown", "scroll", "touchstart"].forEach((e) => window.removeEventListener(e, mark)); };
  }, [leadId]);

  // service worker (shared with the website) + in-app sounds for pushes that arrive while the app is open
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

  const status = WORK_STATUSES.find((s) => s.key === info?.status);
  const title = TITLES[seg[0] ?? ""] ?? "Vishwaship CRM";
  const nav = admin
    ? [{ href: "/crm/", label: "Home", icon: Home, on: !seg[0] }, { href: "/crm/team/", label: "Team", icon: Users, on: seg[0] === "team" }, { href: "/crm/leads/", label: "Leads", icon: ListChecks, on: seg[0] === "leads" || seg[0] === "lead" },
      { href: "/crm/reports/", label: "Reports", icon: BarChart3, on: seg[0] === "reports" || seg[0] === "daily" || seg[0] === "leaderboard" }, { href: "/crm/more/", label: "More", icon: LayoutGrid, on: !["", "team", "leads", "lead", "reports", "daily", "leaderboard"].includes(seg[0] ?? "") }]
    : [{ href: "/crm/", label: "Home", icon: Home, on: !seg[0] || seg[0] === "work" }, { href: "/crm/leads/", label: "Leads", icon: ListChecks, on: seg[0] === "leads" || seg[0] === "lead" },
      { href: "/crm/whatsapp/", label: "WhatsApp", icon: MessageCircle, on: seg[0] === "whatsapp" }, { href: "/crm/followups/", label: "Follow-ups", icon: Clock, on: seg[0] === "followups" },
      { href: "/crm/more/", label: "More", icon: LayoutGrid, on: !["", "work", "leads", "lead", "whatsapp", "followups"].includes(seg[0] ?? "") }];

  const q = (k: string) => sp?.get(k) ?? "";
  let screen: React.ReactNode;
  switch (seg[0]) {
    case undefined: screen = admin ? <AdminHome me={me} /> : <ExecHome me={me} info={info} />; break;
    case "work": screen = <WorkMode me={me} />; break;
    case "leads": screen = <LeadList me={me} key={sp?.toString()} />; break;
    case "lead": screen = <LeadWorkspace me={me} id={seg[1] ?? ""} key={seg[1]} />; break;
    case "followups": screen = <Followups me={me} tab={q("tab") || "today"} />; break;
    case "whatsapp": screen = seg[1] ? <Chat me={me} id={seg[1]} key={seg[1]} /> : <Inbox me={me} />; break;
    case "team": screen = seg[1] ? <Profile me={me} id={seg[1]} key={seg[1]} /> : admin ? <LiveTeam me={me} filter={q("f")} /> : <Profile me={me} id={me.id} />; break;
    case "me": screen = <Profile me={me} id={me.id} />; break;
    case "reports": screen = seg[1] ? <ReportView me={me} rkey={seg[1].replace(/-/g, "_")} key={path + sp?.toString()} /> : <ReportList me={me} />; break;
    case "daily": screen = <DailyReport me={me} />; break;
    case "leaderboard": screen = <Leaderboard me={me} />; break;
    case "negligence": screen = <Negligence me={me} />; break;
    case "remarks": screen = <Remarks me={me} />; break;
    case "meetings": screen = <Meetings me={me} />; break;
    case "commitments": screen = <Commitments me={me} />; break;
    case "bell": screen = <BellScreen me={me} onRead={loadMe} />; break;
    case "settings": screen = <Settings me={me} theme={theme} setTheme={(t) => { setTheme(t); localStorage.setItem("ca-theme", t); }} />; break;
    case "timeline": screen = <Timeline me={me} />; break;
    case "attendance": screen = <Attendance me={me} />; break;
    default: screen = <More me={me} info={info} />;
  }

  return (
    <div className={`ca ${theme}`}>
      <header className="ca-top">
        {seg.length > 0 && <button className="ib" aria-label="Back" onClick={() => (history.length > 1 ? router.back() : router.push("/crm/"))}>‹</button>}
        <h1>{title}</h1>
        <button className="ca-status" onClick={() => setStatusSheet(true)} title="Your status (self-reported)">
          <span style={{ width: 8, height: 8, borderRadius: 5, background: status?.tone === "orange" ? "#f39a2b" : status?.tone === "blue" ? "#3a7be0" : status?.tone === "grey" ? "#9aa7c0" : "#19b37b" }} />
          {status?.label ?? "Available"}
        </button>
        <button className="ib" aria-label="Search leads" onClick={() => setSearchOpen(true)}><Search size={18} /></button>
        <Link className="ib" href="/crm/bell/" aria-label="Notifications"><Bell size={18} />{unread > 0 && <span className="dot">{unread > 99 ? "99+" : unread}</span>}</Link>
      </header>
      <main className="ca-main">{screen}</main>
      <nav className="ca-nav">
        {nav.map((n) => <Link key={n.href} href={n.href} className={n.on ? "on" : ""}><n.icon size={21} />{n.label}</Link>)}
      </nav>
      {statusSheet && <StatusSheet current={info?.status ?? "available"} onClose={() => setStatusSheet(false)} onSaved={() => { setStatusSheet(false); void loadMe(); }} />}
      {searchOpen && <SearchSheet onClose={() => setSearchOpen(false)} onGo={(s) => { setSearchOpen(false); router.push(`/crm/leads/?q=${encodeURIComponent(s)}`); }} />}
      {info && !info.accepted && <Disclosure text={info.disclosure} onOk={async () => { await post({ op: "accept_disclosure" }).catch(() => null); void loadMe(); }} />}
    </div>
  );
}

const TITLES: Record<string, string> = {
  "": "Vishwaship CRM", work: "Start My Work", leads: "Leads", lead: "Lead", followups: "Follow-ups", whatsapp: "WhatsApp", team: "Sales Team", me: "My profile",
  reports: "Reports", daily: "Daily report", leaderboard: "Leaderboard", negligence: "Delays & negligence", remarks: "Instructions & remarks", meetings: "Meetings & demos",
  commitments: "Customer promises", bell: "Notifications", settings: "Settings", timeline: "Activity timeline", attendance: "Attendance", more: "More",
};

function StatusSheet({ current, onClose, onSaved }: { current: string; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(current);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Sheet title="Your status" onClose={onClose}>
      <p className="ca-muted">Shown to your manager as <b>self-reported</b>. Calls and messages logged in the CRM are shown separately.</p>
      <div className="ca-opts">{WORK_STATUSES.map((s) => <button key={s.key} className={`ca-opt ${v === s.key ? "on" : ""}`} onClick={() => setV(s.key)}>{s.label}</button>)}</div>
      <label className="f">Note (optional)</label>
      <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Demo with Sharma Traders" />
      <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy} onClick={async () => {
        setBusy(true);
        try { await post({ op: "status", status: v, note }); onSaved(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
      }}>Save status</button>
    </Sheet>
  );
}

function SearchSheet({ onClose, onGo }: { onClose: () => void; onGo: (s: string) => void }) {
  const [s, setS] = useState("");
  return (
    <Sheet title="Search leads" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (s.trim()) onGo(s.trim()); }} className="ca-search">
        <input autoFocus value={s} onChange={(e) => setS(e.target.value)} placeholder="Name, company, mobile or lead no." />
        <button className="ca-btn o">Search</button>
      </form>
    </Sheet>
  );
}

function Disclosure({ text, onOk }: { text: string; onOk: () => void }) {
  return (
    <div className="ca-sheet-bg">
      <div className="ca-sheet">
        <h2>Before you start</h2>
        <p style={{ whiteSpace: "pre-wrap" }}>{text}</p>
        <ul className="ca-muted" style={{ paddingLeft: 18 }}>
          <li>Recorded: sign-in time, time active in this app, leads you open, calls and messages you log, follow-ups, notes and status you choose.</li>
          <li>Never recorded: microphone, camera, screen, location, your personal WhatsApp chats or other apps.</li>
          <li>Calls you make from your phone are counted only when you save the call report.</li>
        </ul>
        <button className="ca-btn o full" onClick={onOk}>I understand — continue</button>
      </div>
    </div>
  );
}

/** A distinct short tone per notification category (in-app; the Android app uses its own channel sounds). */
let ctx: AudioContext | null = null;
export function playSound(category: string) {
  try {
    ctx = ctx ?? new (window.AudioContext || (window as any).webkitAudioContext)();
    const notes: Record<string, number[]> = {
      new_lead: [660, 880], assigned: [523, 659, 784], whatsapp: [880, 988], followup: [587, 698], overdue: [440, 370, 440],
      meeting: [784, 659], recharge: [523, 784, 1047], conversion: [659, 784, 988, 1319], instruction: [494, 494], escalation: [330, 262, 330, 262],
    };
    const seq = notes[category] ?? [700];
    let t = ctx.currentTime;
    for (const f of seq) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = category === "escalation" || category === "overdue" ? "square" : "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.18);
      t += 0.17;
    }
  } catch { /* sound not allowed until the first tap */ }
}

/** Turn on phone notifications for this login (Web Push; the Android app shows them in its own channels). */
export async function enablePush(): Promise<string> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return "This phone / browser does not support notifications. Install the Vishwaship CRM app.";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return "Notifications are blocked. Allow them in the phone settings for this app.";
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  const r = await fetch("/api/crm/push/", { credentials: "include" });
  if (!r.ok) return "Could not turn on notifications. Please sign in again.";
  const { publicKey } = await r.json();
  const pad = "=".repeat((4 - (publicKey.length % 4)) % 4);
  const raw = atob((publicKey + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const key = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const s = await fetch("/api/crm/push/", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
  return s.ok ? "Notifications are on for this phone." : "Could not turn on notifications.";
}
