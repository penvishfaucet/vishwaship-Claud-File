import { redirect } from "next/navigation";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { marginFromForm } from "@/server/franchise-rates/links";
import { sendRateList } from "@/server/rate-list-email";
import { sendKycApprovedEmail } from "@/server/kyc-approval";
import {
  createOnboardingTemplates, CRM_EXTRA_TEMPLATES, extraTemplateStates, ONBOARDING_SETTING, ONBOARDING_TEMPLATES, onboardingSettings, onboardingTemplateStates, type OnboardingKind,
} from "@/server/crm/onboarding-wa";

export const metadata = { title: "Send Rate List & Messages — Admin" };
export const dynamic = "force-dynamic";

const back = (q: Record<string, string>) => `/admin/customer-messages/?${new URLSearchParams(q).toString()}`;

/** Send a customer their rate list email: name, business, email → Send. */
async function send(fd: FormData) {
  "use server";
  const s = await requireStaff("pricing.write");
  const marginBps = marginFromForm(fd.get("margin"));
  let r: Awaited<ReturnType<typeof sendRateList>>;
  try {
    r = await sendRateList({
      name: String(fd.get("name") ?? ""), business: String(fd.get("business") ?? ""), email: String(fd.get("email") ?? ""),
      marginBps, bcc: String(fd.get("bcc") ?? ""), staffId: s.userId,
    });
  } catch (e) {
    r = { ok: false, message: `Could not send: ${(e as Error).message}`.slice(0, 200) };
  }
  redirect(r.ok ? back({ sent: r.message }) : back({ err: r.message }));
}

/** Send the "KYC approved — your best rates are active" email to any address. */
async function sendKyc(fd: FormData) {
  "use server";
  const s = await requireStaff("kyc.review");
  let r: Awaited<ReturnType<typeof sendKycApprovedEmail>>;
  try {
    r = await sendKycApprovedEmail({ name: String(fd.get("name") ?? ""), business: String(fd.get("business") ?? ""), email: String(fd.get("email") ?? ""), bcc: String(fd.get("bcc") ?? ""), staffId: s.userId });
  } catch (e) {
    r = { ok: false, message: `Could not send: ${(e as Error).message}`.slice(0, 200) };
  }
  redirect((r.ok ? back({ kycsent: r.message }) : back({ kycerr: r.message })) + "#kyc-email");
}

async function createTemplates() {
  "use server";
  const s = await requireStaff("notifications.write");
  const r = await createOnboardingTemplates();
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "onboarding_wa.templates_created", details: { ok: r.ok, message: r.message } });
  redirect(r.ok ? back({ wa: r.message }) : back({ waerr: r.message }) + "#whatsapp");
}

async function saveSwitches(fd: FormData) {
  "use server";
  const s = await requireStaff("notifications.write");
  const v = { signup: fd.get("signup") === "on", kycApproved: fd.get("kycApproved") === "on" };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: ONBOARDING_SETTING, value: v })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: v, updatedAt: new Date() } });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "onboarding_wa.settings", details: v });
  redirect(back({ wa: "Saved" }) + "#whatsapp");
}

const STATE_TEXT: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: "Approved — sending", cls: "c-active" },
  PENDING: { label: "Waiting for Meta review", cls: "c-pending" },
  IN_APPEAL: { label: "In appeal", cls: "c-pending" },
  REJECTED: { label: "Rejected by Meta", cls: "c-cancelled" },
  PAUSED: { label: "Paused by Meta", cls: "c-cancelled" },
  DISABLED: { label: "Disabled by Meta", cls: "c-cancelled" },
  MISSING: { label: "Not created yet", cls: "c-cancelled" },
};

export default async function CustomerMessages({ searchParams }: { searchParams: Promise<{ sent?: string; err?: string; wa?: string; waerr?: string; kycsent?: string; kycerr?: string }> }) {
  const sp = await searchParams;
  const st = await requireStaff("pricing.read");
  const canSend = can(st.role, "pricing.write");
  const canWa = can(st.role, "notifications.write");
  const canKyc = can(st.role, "kyc.review");
  const [states, sw, extra] = await Promise.all([onboardingTemplateStates(), onboardingSettings(), extraTemplateStates()]);
  const missing = (states.ok && Object.values(states.states).some((v) => v === "MISSING")) || (extra.ok && Object.values(extra.states).some((v) => v === "MISSING"));
  const preview = (t: { image: string; body: string; footer: string; button: { text: string } }) => (
    <div style={{ maxWidth: 420, background: "#E7FFDB", borderRadius: 10, padding: 6, boxShadow: "0 1px 2px rgba(0,0,0,.15)" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={t.image} alt="" width={408} height={214} style={{ width: "100%", height: "auto", borderRadius: 8, display: "block" }} />
      <pre className="small" style={{ whiteSpace: "pre-wrap", margin: "6px 4px 0", fontFamily: "inherit" }}>{t.body}</pre>
      <div className="tiny muted" style={{ margin: "4px 4px 0" }}>{t.footer}</div>
      <div className="small b" style={{ textAlign: "center", color: "#027EB5", borderTop: "1px solid rgba(0,0,0,.1)", marginTop: 6, paddingTop: 6 }}>🔗 {t.button.text}</div>
    </div>
  );
  return (
    <>
      <div className="page-h"><h1>Send Rate List &amp; Messages</h1></div>

      <section className="card mt16" style={{ padding: 18 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Send rate list by email</h2>
        <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>
          The customer gets the Vishwaship email with the logo, a <b>Check Rates in Calculator</b> button (their own rate page with their business name),
          a PDF download button and the rate list PDF attached. Sent from the Vishwaship sender email (Email &amp; Sign-in); replies come back to it.
        </p>
        {canSend ? (
          <form action={send} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
            <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor="rl-name">Customer name</label><input id="rl-name" name="name" className="input" required minLength={2} maxLength={80} placeholder="e.g. Shivam" /></div>
            <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="rl-biz">Business name</label><input id="rl-biz" name="business" className="input" required minLength={2} maxLength={80} placeholder="e.g. The Affordable Organic Store" /></div>
            <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="rl-email">Customer email</label><input id="rl-email" name="email" type="email" className="input" required placeholder="name@example.com" /></div>
            <div className="field" style={{ width: 120 }}><label htmlFor="rl-m">Margin (%)</label><input id="rl-m" name="margin" type="number" step="0.01" min="0" max="100" className="input" defaultValue="" placeholder="Defaults" title="Blank = each provider's default margin (Admin → Pricing)" /></div>
            <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="rl-bcc">Hidden copy to (optional)</label><input id="rl-bcc" name="bcc" type="email" className="input" defaultValue={st.email ?? ""} placeholder="your email" /></div>
            <button className="btn btn-orange">Send Rate List</button>
          </form>
        ) : <p className="small muted">Your role cannot send rate lists.</p>}
        <p className="tiny muted mt8">Each send makes the customer&apos;s own rate link (Franchise Rate List → Personal links), where you can change its margin later. The hidden copy is not shown to the customer.</p>
        {sp.sent && <p className="small t-credit mt8" role="status">✓ {sp.sent}</p>}
        {sp.err && <p className="small err mt8" role="alert">{sp.err}</p>}
      </section>

      <section className="card mt16" style={{ padding: 18 }} id="kyc-email">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Send &ldquo;KYC approved&rdquo; email</h2>
        <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>
          The customer gets the Vishwaship email: <b>your KYC is approved and your rates have been customised for our best prices</b>, with
          <b> Start Shipping</b> and <b>See Your Rates</b> buttons. This email also goes out automatically whenever a customer&apos;s KYC is approved
          (KYC review, or <i>Approve KYC manually</i> on the customer&apos;s KYC &amp; Billing tab).
        </p>
        {canKyc ? (
          <form action={sendKyc} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
            <div className="field" style={{ flex: "1 1 200px" }}><label htmlFor="ky-name">Customer name</label><input id="ky-name" name="name" className="input" required minLength={2} maxLength={80} placeholder="e.g. Shivam" /></div>
            <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="ky-biz">Business name</label><input id="ky-biz" name="business" className="input" required minLength={2} maxLength={80} placeholder="e.g. Agni Auto" /></div>
            <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="ky-email">Customer email</label><input id="ky-email" name="email" type="email" className="input" required placeholder="name@example.com" /></div>
            <div className="field" style={{ flex: "1 1 240px" }}><label htmlFor="ky-bcc">Hidden copy to (optional)</label><input id="ky-bcc" name="bcc" type="email" className="input" defaultValue={st.email ?? ""} placeholder="your email" /></div>
            <button className="btn btn-orange">Send KYC Approved Email</button>
          </form>
        ) : <p className="small muted">Your role cannot send this email.</p>}
        {sp.kycsent && <p className="small t-credit mt8" role="status">✓ {sp.kycsent}</p>}
        {sp.kycerr && <p className="small err mt8" role="alert">{sp.kycerr}</p>}
      </section>

      <section className="card mt16" style={{ padding: 18 }} id="whatsapp">
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Automatic WhatsApp to customers</h2>
        <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>
          Sent from your business number (99974 04427, Meta WhatsApp). Each customer gets each message once. Replies — like their parcels per day and
          weight — appear on the customer&apos;s lead in CRM Leads. WhatsApp only sends after Meta approves the message (usually minutes, at most 24 hours).
        </p>
        {!states.ok && <p className="small err" role="alert">{states.message}</p>}
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>When</th><th>Message</th><th>WhatsApp status</th></tr></thead>
          <tbody>{(Object.keys(ONBOARDING_TEMPLATES) as OnboardingKind[]).map((k) => {
            const t = ONBOARDING_TEMPLATES[k];
            const state = states.ok ? states.states[k] : "";
            const s = STATE_TEXT[state] ?? { label: state || "—", cls: "c-pending" };
            return (
              <tr key={k}>
                <td className="b small" style={{ width: 220 }}>{t.label}</td>
                <td>
                  <div style={{ maxWidth: 420, background: "#E7FFDB", borderRadius: 10, padding: 6, boxShadow: "0 1px 2px rgba(0,0,0,.15)" }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={t.image} alt="" width={408} height={214} style={{ width: "100%", height: "auto", borderRadius: 8, display: "block" }} />
                    <pre className="small" style={{ whiteSpace: "pre-wrap", margin: "6px 4px 0", fontFamily: "inherit" }}>{t.body}</pre>
                    <div className="tiny muted" style={{ margin: "4px 4px 0" }}>{t.footer}</div>
                    <div className="small b" style={{ textAlign: "center", color: "#027EB5", borderTop: "1px solid rgba(0,0,0,.1)", marginTop: 6, paddingTop: 6 }}>🔗 {t.button.text}</div>
                  </div>
                </td>
                <td>{states.ok && <span className={`chip ${s.cls}`}>{s.label}</span>}</td>
              </tr>
            );
          })}</tbody></table></div>
        <h3 className="b small mt16" style={{ marginBottom: 4 }}>KYC reminder &amp; offers (send from a CRM lead)</h3>
        <p className="tiny muted" style={{ marginTop: 0, maxWidth: 780 }}>Open the customer in CRM Leads → WhatsApp and pick the message; the photo goes with it. No price or discount is promised in the text, so the team quotes rates per customer.</p>
        {!extra.ok && <p className="small err" role="alert">{extra.message}</p>}
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Use</th><th>Message</th><th>WhatsApp status</th></tr></thead>
          <tbody>{Object.entries(CRM_EXTRA_TEMPLATES).map(([k, t]) => {
            const state = extra.ok ? extra.states[k] : "";
            const s = STATE_TEXT[state] ?? { label: state || "—", cls: "c-pending" };
            return (
              <tr key={k}>
                <td className="b small" style={{ width: 220 }}>{t.label}<div className="tiny muted">{t.category === "MARKETING" ? "Marketing" : "Utility"}</div></td>
                <td>{preview(t)}</td>
                <td>{extra.ok && <span className={`chip ${s.cls}`}>{s.label}</span>}</td>
              </tr>
            );
          })}</tbody></table></div>
        {canWa && missing && <form action={createTemplates} className="mt12"><button className="btn btn-orange btn-sm">Create these messages on WhatsApp</button></form>}
        {canWa && (
          <form action={saveSwitches} className="row wrap mt12" style={{ gap: 16, alignItems: "center" }}>
            <label className="check small"><input type="checkbox" name="signup" defaultChecked={sw.signup} /> Send on sign-up</label>
            <label className="check small"><input type="checkbox" name="kycApproved" defaultChecked={sw.kycApproved} /> Send when KYC is approved</label>
            <button className="btn btn-sm btn-outline">Save</button>
          </form>
        )}
        {sp.wa && <p className="small t-credit mt8" role="status">{sp.wa}</p>}
        {sp.waerr && <p className="small err mt8" role="alert">{sp.waerr}</p>}
      </section>
    </>
  );
}
