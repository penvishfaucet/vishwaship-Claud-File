import { Back, Field, Flash, Head, Status } from "@/components/team/ui";
import { TEMPLATE_VARS } from "@/lib/team/templates";
import { templateSaveAction } from "@/server/team/actions";
import { can } from "@/server/team/authz";
import { listTemplates } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

const CH: Record<string, string> = { email: "Email", whatsapp: "WhatsApp", document: "Document" };
const KIND: Record<string, string> = { message: "Messages to candidates and team", letter: "Appointment letters", policy: "Policies" };
export default async function Templates({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("template", "view");
  const list = await listTemplates(ctx);
  const edit = can(ctx, "template", "edit");
  return (
    <>
      <Head title="Templates" sub="Wording of every message, letter and policy. Saving creates a new version; older versions are kept." />
      <Flash sp={sp} />
      <p className="tm-card tm-small">Letters and policies are drafts marked <Status value="pending" label="Pending legal review" />. They are not legal advice. Have a lawyer review them before real use; then the Super Admin marks the reviewed version as approved.</p>
      {(["message", "letter", "policy"] as const).map((kind) => (
        <section key={kind}><h2>{KIND[kind]}</h2>
          {list.filter((t) => t.def.kind === kind).map((t) => (
            <details className="tm-more" key={t.def.key}><summary>{t.def.name} {t.def.kind !== "message" && !t.channels.some((c) => c.current) ? <Status value="pending" label="Pending legal review" /> : null}</summary>
              {t.channels.map((c) => { const body = c.latest?.body ?? t.def[c.channel] ?? ""; const subject = c.latest?.subject ?? t.def.subject ?? ""; return (
                <form action={templateSaveAction} key={c.channel} style={{ marginBottom: 14 }}><Back value="/team/templates/" /><input type="hidden" name="key" value={t.def.key} /><input type="hidden" name="channel" value={c.channel} />
                  <h3>{CH[c.channel]} <span className="tm-small tm-muted">— {c.latest ? `version ${c.latest.version} (${c.latest.status.replace(/_/g, " ")})` : "built-in wording"}</span></h3>
                  {c.channel === "email" ? <Field label="Subject"><input type="text" name="subject" defaultValue={subject} readOnly={!edit} maxLength={200} /></Field> : null}
                  <Field label="Text"><textarea name="body" defaultValue={body} readOnly={!edit} rows={c.channel === "document" ? 14 : 5} /></Field>
                  {edit ? <div className="tm-row">{t.def.kind !== "message" && ctx.isSuperAdmin ? <label className="tm-check" style={{ margin: 0 }}><input type="checkbox" name="markApproved" />A lawyer has reviewed this version</label> : null}<button className="tm-btn alt auto" type="submit">Save as a new version</button></div> : null}
                </form>); })}
            </details>))}
        </section>))}
      <details className="tm-more"><summary>Fields you can use in a template</summary><p className="tm-small">Write a field inside double curly brackets, for example <code>{"{{candidate_name}}"}</code>. Unknown fields are refused when you save.</p><p className="tm-small">{TEMPLATE_VARS.join(", ")}</p></details>
    </>
  );
}
