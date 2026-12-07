"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { COURIER_FILES_MAX, COURIER_ISSUES, COURIER_NOTE_MAX } from "@/lib/courier-tickets";
import { FILE_ACCEPT } from "@/lib/support";

const errMsg = async (r: Response, fallback: string) => ((await r.json().catch(() => ({}))) as { error?: { message?: string }; message?: string }).error?.message ?? fallback;

/** "Booked via" badge: the partner the AWB was booked through and the courier that carries it. */
export function PartnerBadge({ partner, courier }: { partner: string; courier?: string }) {
  return (
    <span className="ct-partner" title="Booking partner → courier">
      <b>{partner}</b>{courier ? <span className="muted"> → {courier}</span> : null}
    </span>
  );
}

/**
 * Shipment page: raise a ticket with the booking partner. Pick the issue, add a short note and proof (photo,
 * call recording, video, PDF); it is e-mailed to the partner's support address at once.
 */
export function RaiseCourierTicket({ shipmentId, partner, mailReady, awb }: { shipmentId: string; partner: string; mailReady: boolean; awb: string | null }) {
  const [open, setOpen] = useState(false);
  const [issue, setIssue] = useState("");
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();

  if (!open) {
    return (
      <div className="row wrap" style={{ gap: 10, alignItems: "center" }}>
        <button type="button" className="btn btn-sm btn-navy" onClick={() => { setOpen(true); setMsg(null); }} disabled={!awb}>Raise ticket with {partner}</button>
        {!awb && <span className="tiny muted">No AWB yet — nothing to raise.</span>}
        {awb && !mailReady && <span className="tiny t-bad">{partner}&apos;s support e-mail is not saved yet — <a className="link" href="/admin/courier-tickets/#partner-emails">add it</a>.</span>}
        {msg && <span className={`tiny ${msg.ok ? "t-ok" : "t-bad"}`} role="status">{msg.text}</span>}
      </div>
    );
  }
  return (
    <form className="col" style={{ gap: 10 }} onSubmit={async (e) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true); setMsg(null);
      const fd = new FormData();
      fd.set("shipmentId", shipmentId); fd.set("issue", issue); fd.set("note", note);
      for (const f of files) fd.append("files", f);
      const r = await fetch("/api/admin/courier-tickets", { method: "POST", body: fd });
      setBusy(false);
      if (!r.ok) { setMsg({ ok: false, text: await errMsg(r, "Could not raise the ticket") }); return; }
      const j = (await r.json()) as { number: string; ok: boolean; message: string };
      setMsg({ ok: j.ok, text: `Ticket ${j.number} raised. ${j.message}` });
      setOpen(false); setIssue(""); setNote(""); setFiles([]);
      router.refresh();
    }}>
      <label className="col tiny">Issue
        <select className="input" value={issue} onChange={(e) => setIssue(e.target.value)} required>
          <option value="">Select the issue…</option>
          {COURIER_ISSUES.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}
        </select>
      </label>
      <label className="col tiny">Short note (optional, simple English)
        <textarea className="input" rows={3} maxLength={COURIER_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. Pickup boy scanned and took the parcel on 7 Dec. Please update the tracking." required={issue === "other"} />
      </label>
      <label className="col tiny">Proof — photo, call recording, video or PDF (up to {COURIER_FILES_MAX} files)
        <input className="input" type="file" multiple accept={FILE_ACCEPT} onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, COURIER_FILES_MAX))} />
      </label>
      <p className="tiny muted" style={{ margin: 0 }}>The e-mail goes to {partner} with the AWB, courier, pickup and delivery city/state, your note and the files.</p>
      <div className="row wrap" style={{ gap: 8 }}>
        <button className="btn btn-sm btn-navy" disabled={busy || !mailReady}>{busy ? "Sending…" : `Send to ${partner}`}</button>
        <button type="button" className="btn btn-sm btn-soft" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
        {msg && <span className={`tiny ${msg.ok ? "t-ok" : "t-bad"}`} role="status">{msg.text}</span>}
      </div>
    </form>
  );
}

/** Row actions on a courier ticket: send again / reminder, partner's ticket number, close / reopen. */
export function CourierTicketActions({ id, status, partnerRef, sent, overdue, lastError }: { id: string; status: string; partnerRef: string | null; sent: boolean; overdue: boolean; lastError: string | null }) {
  const [ref, setRef] = useState(partnerRef ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  const act = async (action: string, extra: Record<string, string> = {}) => {
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/admin/courier-tickets/${id}/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: await errMsg(r, "Failed") }); return; }
    const j = (await r.json()) as { message?: string };
    setMsg({ ok: true, text: j.message ?? "Done" });
    router.refresh();
  };
  return (
    <div className="col" style={{ gap: 6, minWidth: 210 }}>
      {status === "open" ? (
        <div className="row wrap" style={{ gap: 6 }}>
          {sent
            ? <button type="button" className={`btn btn-sm ${overdue ? "btn-navy" : "btn-outline"}`} disabled={busy} onClick={() => act("reminder")}>Send reminder</button>
            : <button type="button" className="btn btn-sm btn-navy" disabled={busy} onClick={() => act("send")}>Send again</button>}
          <button type="button" className="btn btn-sm btn-soft" disabled={busy} onClick={() => act("close")}>Close</button>
        </div>
      ) : <button type="button" className="btn btn-sm btn-soft" disabled={busy} onClick={() => act("reopen")} style={{ alignSelf: "flex-start" }}>Reopen</button>}
      <form className="row" style={{ gap: 4 }} onSubmit={(e) => { e.preventDefault(); void act("ref", { partnerRef: ref }); }}>
        <input className="input" style={{ padding: "4px 8px", fontSize: 12, width: 130 }} value={ref} maxLength={60} onChange={(e) => setRef(e.target.value)} placeholder="Partner ticket #" aria-label="Partner's ticket number" />
        <button className="btn btn-sm btn-soft" disabled={busy || ref === (partnerRef ?? "")}>Save</button>
      </form>
      {!sent && lastError && <span className="tiny t-bad">{lastError}</span>}
      {msg && <span className={`tiny ${msg.ok ? "t-ok" : "t-bad"}`} role="status">{msg.text}</span>}
    </div>
  );
}

/** One booking partner's support e-mail (To + CC), saved once. */
export function PartnerMailRow({ provider, name, to, cc, hint }: { provider: string; name: string; to: string; cc: string; hint?: string }) {
  const [t, setT] = useState(to);
  const [c, setC] = useState(cc);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  return (
    <form className="row wrap" style={{ gap: 8, alignItems: "flex-end", padding: "8px 0", borderTop: "1px solid var(--line-2)" }} onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setMsg(null);
      const r = await fetch("/api/admin/courier-tickets/mail", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, to: t, cc: c }) });
      setBusy(false);
      setMsg(r.ok ? { ok: true, text: ((await r.json()) as { message: string }).message } : { ok: false, text: await errMsg(r, "Could not save") });
      if (r.ok) router.refresh();
    }}>
      <div className="b small" style={{ flex: "0 0 140px", paddingBottom: 8 }}>{name}</div>
      <label className="col tiny" style={{ flex: "2 1 260px" }}>Support e-mail(s) — To
        <input className="input" value={t} onChange={(e) => setT(e.target.value)} placeholder={hint ?? "support@partner.com"} />
      </label>
      <label className="col tiny" style={{ flex: "1 1 200px" }}>CC (e.g. account manager, your e-mail)
        <input className="input" value={c} onChange={(e) => setC(e.target.value)} placeholder="you@example.com" />
      </label>
      <button className="btn btn-sm btn-navy" disabled={busy || (t === to && c === cc)}>{busy ? "Saving…" : "Save"}</button>
      {msg && <span className={`tiny ${msg.ok ? "t-ok" : "t-bad"}`} role="status">{msg.text}</span>}
    </form>
  );
}
