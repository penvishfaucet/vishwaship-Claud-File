"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ToastHost, useToast } from "@/components/crm-app/ui";
import { WORK_CATEGORIES, isWorkCategory } from "@/lib/crm2";
import type { HomeData, WorkNow } from "@/server/crm2/work";
import { flowGet, flowPost } from "./api";
import { LeadFlow } from "./LeadFlow";

export function WorkScreen(p: { userId: string; cat: string }) { return <ToastHost><div className="ca c2"><Work {...p} /></div></ToastHost>; }

/** Start Work: one customer after the other. The server keeps the place, so a refresh or another phone continues there. */
function Work({ userId, cat }: { userId: string; cat: string }) {
  const toast = useToast();
  const [w, setW] = useState<WorkNow | null>(null);
  const [err, setErr] = useState("");
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const first = useRef(isWorkCategory(cat) ? cat : "");
  const start = useCallback(async (category: string) => {
    setErr(""); setBusy(true);
    try { setW(await flowPost<WorkNow>({ op: "start", category })); setPaused(false); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  const load = useCallback(async () => {
    setErr("");
    try { const x = await flowGet<WorkNow>("work"); setW(x); setPaused(x.session?.status === "paused"); } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => {
    const c = first.current;
    first.current = "";
    if (!c) { void load(); return; }
    history.replaceState(null, "", "/admin/sales360/work/"); // a refresh continues, it does not start again
    void start(c);
  }, [load, start]);

  if (err) return <div className="c2-card"><p className="c2-err" role="alert">{err}</p><button className="c2-btn o" onClick={() => void load()}>Try again</button></div>;
  if (!w) return <p className="c2-mut">Getting your work ready…</p>;
  if (paused && w.session) return (
    <div className="c2-card c2-mid"><h2>Work paused</h2><p>{w.done} completed · {w.left} remaining</p>
      <button className="c2-btn o full big" disabled={busy} onClick={() => void start(w.session!.category)}>Continue work</button>
      <Link className="c2-btn full" href="/admin/sales360/">Home</Link></div>
  );
  if (w.leadId) return (
    <LeadFlow key={w.leadId} id={w.leadId} userId={userId} work={w} onWork={(n) => { if (n) setW(n); else void load(); }}
      onPause={async () => { try { await flowPost({ op: "pause" }); setPaused(true); window.scrollTo({ top: 0 }); } catch (e) { toast((e as Error).message); } }} />
  );
  return (
    <>
      {w.session && (
        <div className="c2-card c2-mid"><h2>{w.total ? "All done 🎉" : "Nothing due here"}</h2>
          <p>{w.total ? `${w.done} completed${w.skipped ? ` · ${w.skipped} skipped` : ""}` : "There is no customer waiting in this list now."}</p>
          {w.skipped > 0 && <button className="c2-btn o full" onClick={async () => { try { setW(await flowPost<WorkNow>({ op: "return_skipped" })); } catch (e) { toast((e as Error).message); } }}>Work on {w.skipped} skipped</button>}
          <Link className="c2-btn full" href="/admin/sales360/day/">Today&apos;s summary</Link></div>
      )}
      <Categories busy={busy} start={(c) => void start(c)} />
    </>
  );
}

const COUNT: Record<string, string[]> = { new: ["new"], reattempt: ["reattempt"], followups: ["overdue", "today"], potential: ["potential"], account: ["account_pending"], kyc: ["kyc_pending"], recharge: ["recharge_pending"], booking: ["first_booking"], retention: ["active", "inactive"] };
function Categories({ start, busy }: { start: (c: string) => void; busy: boolean }) {
  const [h, setH] = useState<HomeData | null>(null);
  useEffect(() => { flowGet<HomeData>("home").then(setH).catch(() => null); }, []);
  return (
    <section className="c2-card"><h3>Choose your work</h3>
      <div className="c2-list">{WORK_CATEGORIES.map((c) => (
        <button key={c.key} type="button" className="c2-line" disabled={busy} onClick={() => start(c.key)}><b>{c.label}</b><span className="c2-mut">{c.key === "all" && h ? `${h.plan.now} due now` : h && COUNT[c.key] ? `${COUNT[c.key].reduce((n, k) => n + (h.counts[k] ?? 0), 0)} in total` : ""} ›</span></button>
      ))}</div>
    </section>
  );
}
