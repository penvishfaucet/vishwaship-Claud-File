"use client";
import { useEffect, useRef, useState } from "react";
import { type Confirmation, type PhoneOtpConfig, confirmPhoneOtp, fbError, firebasePhone } from "@/lib/firebase-phone-client";

/** Staff login, second step. The person types the mobile saved for them; the server accepts only that number. */
export function StaffOtpStep({ config, last2, next }: { config: PhoneOtpConfig; last2: string; next: string }) {
  const [mobile, setMobile] = useState("");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [cool, setCool] = useState(0);
  const conf = useRef<Confirmation | null>(null);
  useEffect(() => { if (cool <= 0) return; const t = setTimeout(() => setCool((c) => c - 1), 1000); return () => clearTimeout(t); }, [cool]);

  async function send() {
    if (busy) return;
    if (!/^[6-9]\d{9}$/.test(mobile) || !mobile.endsWith(last2)) { setErr(`Enter your saved mobile number, the one ending in ${last2}.`); return; }
    setBusy(true); setErr("");
    try {
      conf.current = await (await firebasePhone(config)).send(`+91${mobile}`, "vs-staff-recaptcha", "staff");
      setSent(true); setCode(""); setCool(30);
    } catch (e) { setErr(fbError(e)); }
    setBusy(false);
  }

  async function check() {
    if (busy || code.length !== 6 || !conf.current) return;
    setBusy(true); setErr("");
    let token: string;
    try { token = await confirmPhoneOtp(config, conf.current, code); } catch (e) { setErr(fbError(e)); setBusy(false); return; }
    try {
      const r = await fetch("/api/auth/firebase-phone/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "staff_mfa", idToken: token, next }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { window.location.assign(j.redirect ?? "/admin/"); return; }
      setErr(j?.error?.message ?? "Something went wrong. Please try again.");
    } catch { setErr("No internet connection. Check your network and try again."); }
    setBusy(false);
  }

  return (
    <div className="col" style={{ gap: 12 }}>
      <div id="vs-staff-recaptcha" />
      {!sent ? (
        <form className="col" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <p className="small muted" style={{ margin: 0 }}>We send a 6-digit OTP to your saved mobile number ending in <b>{last2}</b>.</p>
          <div className="field"><label htmlFor="so-mobile">Mobile number</label>
            <input id="so-mobile" className="input" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="10-digit mobile" value={mobile} onChange={(e) => setMobile(e.target.value.replace(/\D/g, "").slice(0, 10))} autoFocus /></div>
          <button className="btn btn-orange btn-lg btn-block" disabled={mobile.length !== 10 || busy}>{busy ? "Sending OTP…" : "Send OTP"}</button>
        </form>
      ) : (
        <form className="col" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); void check(); }}>
          <p className="small muted" style={{ margin: 0 }}>OTP sent to <b>+91 {mobile}</b> · <button type="button" className="link" onClick={() => { setSent(false); setErr(""); }}>Change</button></p>
          <div className="field"><label htmlFor="so-code">6-digit OTP</label>
            <input id="so-code" className="input otp-in" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} autoFocus />
            <p className="tiny muted">Didn&apos;t get it? <button type="button" className="link" onClick={() => void send()} disabled={cool > 0 || busy}>{cool > 0 ? `Resend OTP in ${cool}s` : "Resend OTP"}</button></p></div>
          <button className="btn btn-orange btn-lg btn-block" disabled={code.length !== 6 || busy}>{busy ? "Checking…" : "Verify & Login"}</button>
        </form>
      )}
      {err && <p className="err small" role="alert" style={{ margin: 0 }}>{err}</p>}
    </div>
  );
}
