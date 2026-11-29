import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Keep Admin → WhatsApp Ops in step with Meta's template review (owner 2026-11-30: COD / NDR stayed "pending" in the
 * panel because the status only changed when someone clicked Check). Two ways in:
 *  - Meta's webhook field message_template_status_update (instant, when subscribed in the Meta app), and
 *  - a sweep every 30 minutes that reads the whole template list in one call (Meta limits calls per account).
 * APPROVED → approved (sending starts); REJECTED / PAUSED / DISABLED → rejected (nothing is sent with it).
 */
export function stateFromMeta(status: string | undefined): "approved" | "rejected" | "submitted" | null {
  const s = String(status ?? "").toUpperCase();
  if (s === "APPROVED") return "approved";
  if (["REJECTED", "PAUSED", "DISABLED", "DELETED", "PENDING_DELETION", "ARCHIVED"].includes(s)) return "rejected";
  if (["PENDING", "IN_APPEAL", "LIMIT_EXCEEDED", "FLAGGED", "REINSTATED"].includes(s)) return s === "REINSTATED" ? "approved" : "submitted";
  return null;
}

/** Set the Admin state of the template with this Meta name. Returns how many mappings changed. */
export async function applyTemplateStatus(name: string, status: string | undefined) {
  const state = stateFromMeta(status);
  if (!name || !state) return 0;
  const db = await getDb();
  const r = await db.update(schema.notificationTemplates).set({ approvalState: state, updatedAt: new Date() })
    .where(and(eq(schema.notificationTemplates.channel, "whatsapp"), eq(schema.notificationTemplates.providerTemplateName, name))).returning({ id: schema.notificationTemplates.id });
  return r.length;
}

/** Webhook body from Meta: pick out template review results (field message_template_status_update). */
export async function handleTemplateStatusWebhook(body: Record<string, unknown>) {
  let n = 0;
  for (const e of (Array.isArray(body.entry) ? body.entry : []) as Array<{ changes?: Array<{ field?: string; value?: Record<string, unknown> }> }>) {
    for (const c of e.changes ?? []) {
      if (c.field !== "message_template_status_update") continue;
      n += await applyTemplateStatus(String(c.value?.message_template_name ?? ""), String(c.value?.event ?? ""));
    }
  }
  return n;
}

/** Every 30 minutes: one call for the whole list, then update every template still waiting for review. */
export async function syncSubmittedTemplates() {
  const { whatsappAccount } = await import("@/server/whatsapp/service");
  const acct = await whatsappAccount();
  if (!acct || acct.adapter !== "meta_whatsapp") return 0;
  const db = await getDb();
  const waiting = await db.select({ name: schema.notificationTemplates.providerTemplateName }).from(schema.notificationTemplates)
    .where(and(eq(schema.notificationTemplates.channel, "whatsapp"), inArray(schema.notificationTemplates.approvalState, ["submitted"]))).limit(40);
  if (!waiting.length) return 0;
  const { providerContext } = await import("@/server/providers/registry");
  const { metaPaused, metaTemplateList } = await import("@/server/whatsapp/meta");
  if (metaPaused()) return 0;
  const ctx = await providerContext(acct);
  // one call for the whole list (Meta's per-account limit is tight)
  const list = await metaTemplateList(ctx);
  if (!list.ok) return 0;
  let changed = 0;
  for (const w of waiting) {
    if (!w.name) continue;
    const t = list.templates.get(w.name);
    if (t && stateFromMeta(t.status) !== "submitted") changed += await applyTemplateStatus(w.name, t.status);
    // not on this WhatsApp account (e.g. it went to the test account): back to draft so Create on Meta sends it here
    if (!t) {
      await db.update(schema.notificationTemplates).set({ approvalState: "draft", updatedAt: new Date() })
        .where(and(eq(schema.notificationTemplates.channel, "whatsapp"), eq(schema.notificationTemplates.providerTemplateName, w.name)));
      changed++;
    }
  }
  return changed;
}
