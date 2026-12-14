"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import { crmForgot, crmLogin, type CrmFormState } from "@/server/crm-app/auth-actions";

function Brand() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/crm-icon-192.png" alt="" width={44} height={44} style={{ borderRadius: 12 }} />
      <div>
        <h1>Vishwaship CRM</h1>
        <div className="tag">Track Every Lead. Manage Every Action. Maximize Every Conversion.</div>
      </div>
    </div>
  );
}

export function CrmLoginForm({ next, denied }: { next: string; denied: boolean }) {
  const [st, act, busy] = useActionState<CrmFormState, FormData>(crmLogin, undefined);
  const [show, setShow] = useState(false);
  return (
    <div className="ca ca-login">
      <form action={act} className="box">
        <Brand />
        {denied && <div className="ca-err">This login has no sales CRM access. Ask the admin to give you a Sales role.</div>}
        <input type="hidden" name="next" value={next} />
        <label className="f" htmlFor="id">Email or mobile number</label>
        <input id="id" name="id" autoComplete="username" inputMode="email" required placeholder="you@vishwaship.in or 98XXXXXXXX" />
        <label className="f" htmlFor="pw">Password</label>
        <div style={{ position: "relative" }}>
          <input id="pw" name="password" type={show ? "text" : "password"} autoComplete="current-password" required />
          <button type="button" onClick={() => setShow(!show)} style={{ position: "absolute", right: 6, top: 6, border: 0, background: "transparent", color: "#5e6b85", padding: 8 }}>{show ? "Hide" : "Show"}</button>
        </div>
        <label className="ca-check"><input type="checkbox" name="remember" defaultChecked /> Remember me (stay signed in on this phone)</label>
        {st?.error && <div className="ca-err">{st.error}</div>}
        <button className="ca-btn o full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <div style={{ marginTop: 14, display: "flex", justifyContent: "space-between", fontSize: 14 }}>
          <Link href="/crm/forgot/" style={{ color: "#1f5fbf" }}>Forgot password?</Link>
          <span style={{ color: "#5e6b85" }}>Staff only</span>
        </div>
        <p style={{ fontSize: 12, color: "#5e6b85", marginTop: 14 }}>Your CRM activity (leads, calls you log, messages, follow-ups, sign-in time) is recorded for sales management. The app never uses your microphone, camera, screen or personal chats.</p>
      </form>
    </div>
  );
}

export function CrmForgotForm() {
  const [st, act, busy] = useActionState<CrmFormState, FormData>(crmForgot, undefined);
  const [email, setEmail] = useState("");
  const code = st?.step === "code";
  return (
    <div className="ca ca-login">
      <form action={act} className="box">
        <Brand />
        <h2 style={{ fontSize: 17, margin: "10px 0 4px" }}>Reset password</h2>
        <label className="f" htmlFor="em">Work email</label>
        <input id="em" name="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} readOnly={code} />
        {code && (<>
          <label className="f" htmlFor="otp">6-digit code from the email</label>
          <input id="otp" name="otp" inputMode="numeric" maxLength={6} required autoComplete="one-time-code" />
          <label className="f" htmlFor="np">New password (8+ characters)</label>
          <input id="np" name="password" type="password" minLength={8} required autoComplete="new-password" />
          <label className="f" htmlFor="cp">Confirm new password</label>
          <input id="cp" name="confirm" type="password" minLength={8} required autoComplete="new-password" />
        </>)}
        {st?.error && <div className="ca-err">{st.error}</div>}
        {st?.ok && <div className="ca-ok">{st.ok}</div>}
        <button className="ca-btn o full" disabled={busy} style={{ marginTop: 10 }}>{busy ? "Please wait…" : code ? "Save new password" : "Send code"}</button>
        <div style={{ marginTop: 14, fontSize: 14 }}><Link href="/crm/login/" style={{ color: "#1f5fbf" }}>Back to sign in</Link></div>
      </form>
    </div>
  );
}
