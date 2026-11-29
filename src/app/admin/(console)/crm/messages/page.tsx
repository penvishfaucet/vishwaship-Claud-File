import Link from "next/link";
import { CrmMessagesEditor } from "@/components/admin/CrmMessagesEditor";
import { requireStaff } from "@/server/auth/session";
import { isManager, quickMessages } from "@/server/crm/leads";
import { AdminOpForm } from "@/components/admin/AdminOpForm";
import { approvedTemplates, autoIntroSettings, crmWaConfig } from "@/server/crm/whatsapp";

export const dynamic = "force-dynamic";
export const metadata = { title: "WhatsApp messages — CRM — Vishwaship Admin" };

/** Admin → CRM → Messages: the ready WhatsApp messages on every lead (Call card, lead page). Owner / CRM managers edit them. */
export default async function CrmMessages() {
  const s = await requireStaff("crm.read");
  const list = await quickMessages();
  const manager = isManager(s);
  const wa = await crmWaConfig();
  const auto = await autoIntroSettings();
  const tl = wa ? await approvedTemplates(wa).catch(() => null) : null;
  const names = tl && tl.ok ? tl.templates.map((t) => t.name) : [];
  return (
    <>
      <p className="small"><Link className="link" href="/admin/crm/">← CRM Leads</Link></p>
      <div className="page-h"><div><h1>WhatsApp messages</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>Ye ready messages har lead par WhatsApp button me aate hain. <b>{"{name}"}</b> ki jagah lead ka pehla naam apne aap aa jata hai. Pehla message “intro”, B2B ke liye “b2b”, dusre call ke baad “followup” key wala message use hota hai.</p></div></div>
      <section className="card mb16" style={{ padding: 16 }}>
        <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>⚡ Naye ad lead ko apne aap pehla WhatsApp</h2>
        <p className="small muted" style={{ marginTop: 0 }}>Lead aate hi 1 minute me approved intro template (photo / video ke saath) chala jata hai — call se pehle hi customer ko Vishwaship yaad rehta hai. B2B / cargo leads ko B2B template.</p>
        {!wa ? <p className="small">Pehle <Link className="link" href="/admin/services/">WhatsApp for CRM Leads</Link> jodiye (API Keys &amp; Services).</p>
          : manager ? (
            <AdminOpForm endpoint="/api/admin/crm" op="auto_intro_save" submit="Save" fields={[
              { name: "enabled", label: "ON — naye ad lead ko apne aap pehla WhatsApp bhejo", type: "checkbox", value: auto.enabled },
              { name: "template", label: "Intro template (sellers)", type: "select", value: auto.template, options: [["", "— choose —"], ...names.map((n) => [n, n] as [string, string])] },
              { name: "b2bTemplate", label: "B2B / cargo template (optional)", type: "select", value: auto.b2bTemplate, options: [["", "— same as intro —"], ...names.map((n) => [n, n] as [string, string])] },
            ]} />
          ) : <p className="small">{auto.enabled ? `ON — ${auto.template}` : "OFF"}</p>}
        {wa && tl && !tl.ok && <p className="tiny red">{tl.message}</p>}
      </section>
      <CrmMessagesEditor initial={list} canEdit={manager} />
      <p className="tiny muted mt16">Ye messages aapke apne WhatsApp se jaate hain (chat khulti hai, aap Send dabate hain). Approved Meta templates (photo / video ke saath, ek click me) “WhatsApp for CRM Leads” jodne ke baad lead page par milte hain.</p>
    </>
  );
}
