import { notFound, redirect } from "next/navigation";
import { PublicShell } from "@/components/team/PublicShell";
import { Field, Flash, Sim } from "@/components/team/ui";
import { readSession } from "@/server/auth/session";
import { candidateCodeAction, candidateLoginAction } from "@/server/team/candidate-actions";
import { portalSwitchOn } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";
import { readPendingContact } from "@/server/team/candidate-pending";

export const dynamic = "force-dynamic";
export const metadata = { title: "Check your application — Vishwaship", robots: { index: false, follow: false } };

export default async function CandidateLogin({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; sent?: string }> }) {
  const sp = await searchParams;
  if (!(await portalSwitchOn())) notFound();
  if (await readSession("candidate").catch(() => null)) redirect("/candidate/");
  const pend = sp.sent ? await readPendingContact() : null;
  const step2 = !!pend?.target;
  return (
    <PublicShell mock={(await deliveryMode()) === "mock"}>
      <h1>Check your application</h1><p className="tm-muted">Sign in with the email or mobile number you applied with. No password needed.</p>
      <Flash sp={sp} />
      <section className="tm-card">
        {!step2 ? (
          <form action={candidateCodeAction}><input type="hidden" name="back" value="/candidate/login/" />
            <Field label="Email address or mobile number"><input type="text" name="target" autoComplete="email" required /></Field><button className="tm-btn" type="submit">Send me a code</button></form>
        ) : (
          <form action={candidateLoginAction}><input type="hidden" name="target" value={pend?.target} />
            {pend?.sim ? <p className="tm-flash ok"><Sim /> Nothing was sent. Your practice code is <b>{pend?.sim}</b>.</p> : <p className="tm-flash ok">If {pend?.target} is on an application, a code is on its way. It is valid for 10 minutes.</p>}
            <Field label="6-digit code"><input type="text" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus /></Field>
            <button className="tm-btn" type="submit">Sign in</button><p className="tm-small"><a href="/candidate/login/">Use a different contact</a></p></form>
        )}
      </section>
    </PublicShell>
  );
}
