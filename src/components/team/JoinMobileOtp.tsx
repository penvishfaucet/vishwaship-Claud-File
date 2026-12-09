"use client";
import { useRef, useState } from "react";
import { type Confirmation, type PhoneOtpConfig, confirmPhoneOtp, fbError, firebasePhone } from "@/lib/firebase-phone-client";
import { joinOtpFinish, joinOtpStart } from "@/server/team/join-actions";

/** Step 1 of the staff sign-up link: confirm the mobile number with a one-time password (SMS). */
export function JoinMobileOtp({ token, config, mobile: initial, verified }: { token: string; config: PhoneOtpConfig | null; mobile: string; verified: boolean }) {
  const [mobile, setMobile] = useState(initial);
  const [step, setStep] = useState<"mobile" | "code">("mobile");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [practice, setPractice] = useState<string | null>(null);
  const [change, setChange] = useState(!verified);
  const conf = useRef<Confirmation | null>(null);
  const valid = /^[6-9]\d{9}$/.test(mobile);

  if (!change) return (
    <div>
      <p><b>+91 {initial}</b> is confirmed.</p>
      <div className="tm-row"><a className="tm-btn auto" href={`/join/${token}/?step=basic`}>Continue</a><button type="button" className="tm-btn alt auto" onClick={() => setChange(true)}>Use another number</button></div>
    </div>
  );

  async function send() {
    if (!valid || busy) return;
    setBusy(true); setErr("");
    const r = await joinOtpStart(token, mobile);
    if (!r.ok) { setErr(r.error); setBusy(false); return; }
    if (r.mode === "firebase" && config) {
      try { conf.current = await (await firebasePhone(config)).send(`+91${mobile}`, "tm-recaptcha", "staff"); }
      catch (e) { setErr(fbError(e)); setBusy(false); return; }
    } else setPractice(r.devCode);
    setStep("code"); setCode(""); setBusy(false);
  }

  async function check() {
    if (!/^\d{6}$/.test(code) || busy) return;
    setBusy(true); setErr("");
    let proof: { code?: string; idToken?: string } = { code };
    if (conf.current && config) {
      try { proof = { idToken: await confirmPhoneOtp(config, conf.current, code) }; } catch (e) { setErr(fbError(e)); setBusy(false); return; }
    }
    const r = await joinOtpFinish(token, proof);
    if (!r.ok) { setErr(r.error); setBusy(false); return; }
    window.location.assign(`/join/${token}/?step=basic&ok=${encodeURIComponent("Mobile number confirmed.")}`);
  }

  return (
    <div>
      {err ? <div className="tm-flash err" role="alert">{err}</div> : null}
      <div id="tm-recaptcha" />
      {step === "mobile" ? (
        <>
          <div className="tm-field"><label>Your mobile number<input type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} value={mobile} onChange={(e) => setMobile(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="10-digit mobile number" /></label><small>We send a one-time password (OTP) by SMS to confirm it is yours. Use the number you will keep for work.</small></div>
          <button type="button" className="tm-btn" disabled={!valid || busy} onClick={send}>{busy ? "Sending…" : "Send OTP"}</button>
        </>
      ) : (
        <>
          <p>We sent a 6-digit OTP to <b>+91 {mobile}</b>.</p>
          {practice ? <p className="tm-flash ok" role="status">Practice mode on this computer: your code is <b>{practice}</b>. On the live site it comes by SMS.</p> : null}
          <div className="tm-field"><label>OTP<input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} /></label></div>
          <div className="tm-row"><button type="button" className="tm-btn auto" disabled={code.length !== 6 || busy} onClick={check}>{busy ? "Checking…" : "Confirm"}</button><button type="button" className="tm-btn alt auto" disabled={busy} onClick={() => { setStep("mobile"); setErr(""); }}>Change number or resend</button></div>
        </>
      )}
    </div>
  );
}
