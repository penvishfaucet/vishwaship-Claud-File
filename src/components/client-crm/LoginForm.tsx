"use client";
import { useActionState } from "react";
import { clientStaffLogin } from "@/server/client-crm/auth-actions";

export function ClientStaffLoginForm() {
  const [state, action, pending] = useActionState(clientStaffLogin, undefined);
  return (
    <>
      <span className="pill">Sales staff</span>
      <h1 style={{ fontSize: 24, marginTop: 12 }}>CRM login</h1>
      <p className="muted small" style={{ margin: "4px 0 18px" }}>For the sales staff of a business. Your company&apos;s owner gives you the password.</p>
      <form className="col" style={{ gap: 14 }} action={action}>
        <div className="field"><label htmlFor="identifier">Mobile or email</label><input id="identifier" name="identifier" className="input" required autoFocus autoComplete="username" /></div>
        <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" className="input" type="password" required autoComplete="current-password" /></div>
        {state?.error && <p className="err small" role="alert">{state.error}</p>}
        <button className="btn btn-navy btn-lg btn-block" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
        <p className="center tiny muted" style={{ margin: 0 }}>Forgot your password? Ask your company&apos;s owner for a new one.</p>
      </form>
    </>
  );
}
