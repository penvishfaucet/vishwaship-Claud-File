import { ChoiceButton } from "@/components/team/ChoiceButton";
import { notFound } from "next/navigation";
import { PublicShell } from "@/components/team/PublicShell";
import { Field, Flash, Sim, Status, dDate, dINR } from "@/components/team/ui";
import { readSession } from "@/server/auth/session";
import { offerPdfAction, offerRespondAction, offerSimulateSignAction } from "@/server/team/candidate-actions";
import { offerByToken } from "@/server/team/hiring/offers";
import { portalSwitchOn } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your offer — Vishwaship", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

/** The candidate's offer, opened from the secure link. The link works only for the version it was sent for. */
export default async function OfferPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; err?: string }> }) {
  const [{ token }, sp] = [await params, await searchParams];
  if (!(await portalSwitchOn())) notFound();
  const v = await offerByToken(token);
  const mock = (await deliveryMode()) === "mock";
  if (v.state !== "ok") {
    const text = { invalid: ["This link is not valid", "Please open the newest link from our email or WhatsApp message."], replaced: ["This offer was replaced or withdrawn", "If we sent you a newer offer, please use that link. Otherwise contact HR."], expired: ["This offer has expired", "Please contact HR if you are still interested."] }[v.state];
    return <PublicShell mock={mock}><Flash sp={sp} /><div className="tm-card" role="alert"><h1>{text[0]}</h1><p>{text[1]}</p><p><a href="/candidate/">Go to your application</a></p></div></PublicShell>;
  }
  const s = await readSession("candidate").catch(() => null);
  const signedIn = !!s && s.userId === v.candidateUserId;
  const { offer: o, terms, signature: sig } = v;
  return (
    <PublicShell mock={mock}>
      <h1>Your offer from Vishwaship</h1><p className="tm-muted">{v.candidateName} · {o.jobTitle} · version {o.version}</p>
      <Flash sp={sp} />
      <ol className="tm-steps" aria-label="Steps"><li className={o.status === "sent" ? "on" : "done"}>1. Read and respond</li><li className={o.status === "accepted" && sig?.status !== "signed" ? "on" : sig?.status === "signed" ? "done" : ""}>2. Sign</li><li className={sig?.status === "signed" ? "on" : ""}>3. Joining documents</li></ol>
      <section className="tm-card"><h2>Offer summary</h2>
        <dl className="tm-dl"><dt>Role</dt><dd>{o.jobTitle}</dd><dt>Start date</dt><dd>{dDate(o.startDate)}</dd><dt>Pay per year</dt><dd><b>{dINR(terms.annualCtcPaise)}</b></dd>
          {terms.pay.map((p) => <><dt key={`${p.label}-l`}>{p.label}</dt><dd key={`${p.label}-v`}>{dINR(p.monthlyPaise)} per month</dd></>)}
          <dt>Probation</dt><dd>{o.probationMonths != null ? `${o.probationMonths} months` : "—"}</dd><dt>Notice period</dt><dd>{o.noticePeriodDays != null ? `${o.noticePeriodDays} days` : "—"}</dd><dt>Valid until</dt><dd>{dDate(o.expiresAt)}</dd></dl>
        {signedIn ? <form action={offerPdfAction} target="_blank" style={{ marginTop: 10 }}><input type="hidden" name="token" value={token} /><button className="tm-btn alt auto" type="submit">Open the full offer letter (PDF)</button></form>
          : <p className="tm-small tm-muted" style={{ marginTop: 10 }}>To open the full letter as a PDF, <a href="/candidate/login/">sign in to your portal</a> first, then come back to this link.</p>}
      </section>
      {o.status === "sent" ? (
        <section className="tm-card"><h2>Your response</h2>
          <form action={offerRespondAction}><input type="hidden" name="token" value={token} /><label className="tm-check"><input type="checkbox" name="agree" />I have read the offer and want to accept it.</label><ChoiceButton className="tm-btn" name="response" value="accept">Accept the offer</ChoiceButton></form>
          <details className="tm-more" style={{ marginTop: 10 }}><summary>Decline the offer</summary><form action={offerRespondAction}><input type="hidden" name="token" value={token} /><Field label="Reason (optional)"><input type="text" name="reason" maxLength={500} /></Field><ChoiceButton className="tm-btn danger" name="response" value="decline">Decline</ChoiceButton></form></details>
        </section>) : null}
      {o.status === "accepted" && sig && sig.status !== "signed" ? (
        <section className="tm-card"><h2>Sign the offer</h2>
          {sig.simulated ? <><p><Sim /> No e-signature provider is connected yet. In practice mode this button plays the provider’s “signed” message so the rest of the journey can be tested. It is not a legally valid signature.</p>
            <form action={offerSimulateSignAction}><input type="hidden" name="token" value={token} /><button className="tm-btn" type="submit">Simulate signature</button></form></> : <p>We have sent the signing request to your email. Sign it there; this page updates once the signature is confirmed.</p>}
        </section>) : null}
      {sig?.status === "signed" ? <section className="tm-card"><h2><Status value="signed" /> {sig.simulated ? <Sim /> : null}</h2><p>Thank you. Next step: upload your joining documents.</p><a className="tm-btn auto" href="/candidate/">Go to my joining steps</a></section> : null}
      {o.status === "declined" ? <section className="tm-card"><p>You declined this offer. Thank you for letting us know.</p></section> : null}
    </PublicShell>
  );
}
