"use client";
import { useState } from "react";
import { ID_PROOFS, KYC_FILES, type KycData, type KycFile } from "@/lib/staff-kyc";

/** KYC of a staff member on /admin/joining/. Files are saved one by one as they are chosen; the form is sent at the end. */
export function StaffKycForm({ have, start, note }: { have: string[]; start: Partial<KycData>; note: string | null }) {
  const [files, setFiles] = useState<Record<string, "ok" | "busy" | undefined>>(Object.fromEntries(have.map((k) => [k, "ok"])));
  const [idType, setIdType] = useState<string>(start.idType ?? "aadhaar"), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const saving = Object.values(files).includes("busy");
  async function upload(kind: KycFile, input: HTMLInputElement) {
    const f = input.files?.[0];
    if (!f) return;
    setErr("");
    if (f.size > 5 * 1024 * 1024) { setErr("The file is larger than 5 MB."); input.value = ""; return; }
    const before = files[kind];
    setFiles((x) => ({ ...x, [kind]: "busy" }));
    const fd = new FormData(); fd.set("kind", kind); fd.set("file", f);
    let ok = false;
    try { const r = await fetch("/api/admin/staff-kyc/", { method: "POST", body: fd }); ok = r.ok; if (!ok) setErr((await r.json().catch(() => null))?.error?.message ?? "The file could not be saved."); } catch { setErr("No internet connection. Please try again."); }
    if (!ok) input.value = "";
    setFiles((x) => ({ ...x, [kind]: ok ? "ok" : before }));
  }
  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      const r = await fetch("/api/admin/staff-kyc/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))) });
      if (!r.ok) { setErr((await r.json().catch(() => null))?.error?.message ?? "It could not be saved. Please try again."); return; }
      window.location.assign("/admin/joining/");
    } catch { setErr("No internet connection. Please try again."); } finally { setBusy(false); }
  }
  const f = (k: keyof KycData, label: string, p: React.InputHTMLAttributes<HTMLInputElement> = {}) => <div className="field"><label htmlFor={`k-${k}`}>{label}</label><input id={`k-${k}`} name={k} className="input" autoComplete="off" defaultValue={start[k] ?? ""} {...p} /></div>;
  return (
    <form onSubmit={send} noValidate className="col" style={{ gap: 14 }}>
      {note && <p className="err small" role="alert" style={{ margin: 0 }}>Please correct: {note}</p>}
      <div className="hr-grid">
        {f("dob", "Date of birth", { type: "date" })}{f("parentName", "Father's / mother's / spouse's name")}{f("address", "Full address with PIN code")}
        {f("emergencyName", "Emergency contact: name")}{f("emergencyMobile", "Emergency contact: mobile", { inputMode: "numeric" })}{f("qualification", "Highest qualification (optional)")}
      </div>
      <h3 className="hr-h">ID proof</h3>
      <div className="hr-grid">
        <div className="field"><label htmlFor="k-idType">ID proof</label><select id="k-idType" name="idType" className="select" value={idType} onChange={(e) => setIdType(e.target.value)}>{Object.entries(ID_PROOFS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        {idType === "aadhaar" && f("aadhaarLast4", "Last 4 digits of the Aadhaar", { inputMode: "numeric", maxLength: 4 })}
        {f("pan", "PAN (optional)", { maxLength: 10 })}
      </div>
      <h3 className="hr-h">Bank account for the salary</h3>
      <div className="hr-grid">{f("accountName", "Name on the account")}{f("account", "Account number", { inputMode: "numeric" })}{f("ifsc", "IFSC", { maxLength: 11 })}{f("upi", "UPI ID (optional)")}</div>
      <h3 className="hr-h">Photo and documents</h3>
      <ul className="hr-files">{(Object.keys(KYC_FILES) as KycFile[]).map((k) => (
        <li key={k}><label htmlFor={`f-${k}`}><b>{KYC_FILES[k].label}</b><small>{files[k] === "ok" ? "Saved ✓" : files[k] === "busy" ? "Saving…" : KYC_FILES[k].need ? "Needed" : "Optional"}</small></label>
          <input id={`f-${k}`} type="file" accept={k === "photo" ? "image/jpeg,image/png" : "image/jpeg,image/png,application/pdf"} disabled={busy} onChange={(e) => void upload(k, e.currentTarget)} /></li>
      ))}</ul>
      <p className="tiny muted" style={{ margin: 0 }}>Your details are stored encrypted and used only for your job: identity check, salary and legal records. Only the owner can see them.</p>
      {err && <p className="err small" role="alert" style={{ margin: 0 }}>{err}</p>}
      <div><button className="btn btn-orange" disabled={busy || saving}>{busy ? "Sending…" : "Save and continue"}</button></div>
    </form>
  );
}
