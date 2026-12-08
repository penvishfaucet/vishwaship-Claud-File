import { Field, Flash, Head, Sim } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { stepUpSendAction, stepUpVerifyAction } from "@/server/team/actions";
import { requireTeam } from "@/server/team/session";
import { stepUpMethod } from "@/server/team/stepup";

/** The second sign-in step, asked only before sensitive actions (owner decision). */
export default async function Confirm({ searchParams }: { searchParams: Promise<{ next?: string; err?: string; sent?: string; sim?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam();
  const method = await stepUpMethod(ctx);
  const next = sp.next?.startsWith("/team/") ? sp.next : "/team/";
  return (
    <div style={{ maxWidth: 520 }}>
      <Head title={T.confirmTitle} />
      <Flash sp={{ err: sp.err }} />
      <div className="tm-card">
        <p>{T.confirmBody}</p>
        {method === "otp" && !sp.sent ? (
          <form action={stepUpSendAction}><input type="hidden" name="next" value={next} />
            <p>We will send a 6-digit code to <b>{ctx.email ?? "your work email"}</b>.</p>
            <button className="tm-btn" type="submit">Send me a code</button></form>
        ) : (
          <form action={stepUpVerifyAction}><input type="hidden" name="next" value={next} />
            {sp.sim ? <p className="tm-flash ok"><Sim /> No email was sent. Your practice code is <b>{sp.sim}</b>.</p> : null}
            <Field label={method === "totp" ? "Code from your authenticator app" : "6-digit code from your email"}><input type="text" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus /></Field>
            <button className="tm-btn" type="submit">Confirm</button>
          </form>
        )}
        {method === "otp" && sp.sent ? <form action={stepUpSendAction} style={{ marginTop: 10 }}><input type="hidden" name="next" value={next} /><button className="tm-btn alt sm" type="submit">Send a new code</button></form> : null}
      </div>
      <p className="tm-small tm-muted">After confirming you return to where you were. Repeat the action and it will go through.</p>
    </div>
  );
}
