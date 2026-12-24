"use client";
import { useState } from "react";

/** Simple CRM → Live Google Sheet: one tap makes the key and gives the ready script (owner only). */
export function LiveSheetCard({ on, last }: { on: boolean; last: string }) {
  const [busy, setBusy] = useState(false);
  const [script, setScript] = useState("");
  const [state, setState] = useState(on);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function run(op: "connect" | "off") {
    if (state && !window.confirm(op === "off" ? "Stop the live sheet? It will no longer sync." : "Make a new code? The sheet connected now will stop syncing.")) return;
    setBusy(true); setMsg(null);
    const r = await fetch("/api/admin/sales360/live-sheet/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: j.error?.message ?? "Something went wrong" });
    setState(op === "connect"); setScript(j.script ?? "");
    if (op === "off") setMsg({ ok: true, text: "Live sheet stopped" });
  }
  async function copy() {
    try { await navigator.clipboard.writeText(script); setMsg({ ok: true, text: "Code copied" }); } catch { setMsg({ ok: false, text: "Select the code below and copy it" }); }
  }
  return (
    <details className="s3-card sc-live" open={!!script}>
      <summary><b>🔄 Live Google Sheet</b> <span className={`s3-pill ${state ? "green" : "orange"}`}>{state ? "Connected" : "Not connected"}</span> {last && <small>Last sync {last}</small>}</summary>
      <p className="sc-note">One tab for every position. Sign-up, KYC, first recharge and booking move a lead by themselves. Salesman, note, follow-up and status chosen in the sheet are saved here.</p>
      <div className="sc-excel">
        <button className="s3-btn pri" disabled={busy} onClick={() => run("connect")}>{busy ? "Please wait…" : state ? "Make a new code" : "Connect a Google Sheet"}</button>
        {state && <button className="s3-btn" disabled={busy} onClick={() => run("off")}>Stop</button>}
      </div>
      {msg && <p className={`s3-msg ${msg.ok ? "ok" : "err"}`} role="status">{msg.text}</p>}
      {script && (
        <>
          <ol className="sc-live-steps">
            <li><button className="s3-btn sm pri" onClick={copy}>Copy the code</button></li>
            <li>Open a new sheet: <a href="https://sheets.new" target="_blank" rel="noreferrer">sheets.new</a>, then menu <b>Extensions → Apps Script</b>.</li>
            <li>Delete what is there, paste the code and press <b>Save</b> (Ctrl + S).</li>
            <li>Choose <b>setup</b> at the top and press <b>Run</b>. Google asks for permission: choose your account → <b>Advanced</b> → <b>Go to project</b> → <b>Allow</b>.</li>
            <li>Go back to the sheet: all tabs are there.</li>
          </ol>
          <p className="sc-note">Keep the code private. Anyone you give the sheet to as an editor sees all leads and mobile numbers.</p>
          <textarea className="input sc-live-code" readOnly value={script} onFocus={(e) => e.target.select()} aria-label="Code for Google Sheets" />
        </>
      )}
    </details>
  );
}
