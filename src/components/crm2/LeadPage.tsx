"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ToastHost, useToast } from "@/components/crm-app/ui";
import { LIVES, MANUAL_LIVES, lifeLabel } from "@/lib/crm2";
import { flowPost } from "./api";
import { JunkSheet, LeadFlow, RescheduleSheet } from "./LeadFlow";

export type Tools = { name: string; mgr: boolean; closed: boolean; customer: boolean; hasOrg: boolean; review: boolean; held: string | null; life: string | null; hasFollowUp: boolean; labels: Record<string, string> };
/** Guided work on the lead page, plus close, reschedule and the manager's tools. */
export function LeadPage({ id, userId, tools: t, canWork }: { id: string; userId: string; tools: Tools; canWork: boolean }) {
  const router = useRouter();
  const [n, setN] = useState(0);
  const changed = () => { setN((x) => x + 1); router.refresh(); };
  return <ToastHost><div className="ca c2" id="flow"><LeadFlow key={n} id={id} userId={userId} onSaved={() => router.refresh()} />{canWork && <LeadTools id={id} t={t} changed={changed} />}</div></ToastHost>;
}
function LeadTools({ id, t, changed }: { id: string; t: Tools; changed: () => void }) {
  const toast = useToast();
  const [sheet, setSheet] = useState<"" | "junk" | "move">("");
  const [life, setLife] = useState(""), [why, setWhy] = useState(""), [acct, setAcct] = useState(""), [again, setAgain] = useState(""), [busy, setBusy] = useState(false);
  const run = async (b: Record<string, unknown>, ok: string) => { setBusy(true); try { await flowPost({ id, ...b }); toast(ok); setWhy(""); setLife(""); setAcct(""); setAgain(""); changed(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); } };
  return (
    <>
      <div className="c2-two">
        {!t.closed && t.hasFollowUp && <button type="button" className="c2-btn c2-gap" onClick={() => setSheet("move")}>Reschedule follow-up</button>}
        {!t.closed && !t.customer && <button type="button" className="c2-btn" onClick={() => setSheet("junk")}>Close / Junk</button>}
      </div>
      {t.mgr && (t.closed || t.review || t.held || !t.hasOrg) && (
        <details className="c2-card" open={t.review}><summary><b>Manager tools</b></summary>
          {t.closed && <><label className="c2-lab" htmlFor="mt-r">Open this lead again: why?</label><input id="mt-r" value={again} maxLength={300} onChange={(e) => setAgain(e.target.value)} /><button type="button" className="c2-btn" disabled={busy} onClick={() => void run({ op: "restore", reason: again }, "Lead opened again")}>Open again</button></>}
          {t.review && <><p>Too many calls were not answered. Try again, transfer the lead or close it.</p><button type="button" className="c2-btn o" disabled={busy} onClick={() => void run({ op: "retry_review" }, "Back in the work list")}>Try again</button></>}
          {t.held && <><p className="c2-note">The step was set by hand: {t.held}</p><button type="button" className="c2-btn" disabled={busy} onClick={() => void run({ op: "life_auto" }, "Automatic step is on")}>Use the automatic step</button></>}
          {!t.closed && !t.hasOrg && <>
            <label className="c2-lab" htmlFor="mt-l">Change the step by hand</label>
            <select id="mt-l" value={life} onChange={(e) => setLife(e.target.value)}><option value="">Pick a step</option>{LIVES.filter((x) => MANUAL_LIVES.includes(x.key) && x.key !== t.life).map((x) => <option key={x.key} value={x.key}>{lifeLabel(x.key, t.labels)}</option>)}</select>
            <input aria-label="Reason" placeholder="Reason" value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} />
            <button type="button" className="c2-btn" disabled={busy || !life} onClick={() => void run({ op: "life", life, reason: why }, "Step changed")}>Change step</button>
            <p className="c2-mut">KYC, recharge and shipment steps come only from the customer&apos;s account.</p>
            <label className="c2-lab" htmlFor="mt-a">Customer registered with another number? Link the account</label>
            <input id="mt-a" placeholder="Mobile or e-mail of the account" value={acct} maxLength={200} onChange={(e) => setAcct(e.target.value)} />
            <button type="button" className="c2-btn" disabled={busy || acct.trim().length < 3} onClick={() => void run({ op: "link_account", value: acct }, "Account linked")}>Link account</button></>}
        </details>
      )}
      {sheet === "junk" && <JunkSheet id={id} onClose={() => setSheet("")} onSaved={() => { setSheet(""); toast("Lead closed"); changed(); }} />}
      {sheet === "move" && <RescheduleSheet id={id} name={t.name} onClose={() => setSheet("")} onSaved={() => { setSheet(""); toast("New time saved"); changed(); }} />}
    </>
  );
}
