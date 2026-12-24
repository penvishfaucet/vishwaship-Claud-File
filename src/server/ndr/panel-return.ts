import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { ROLE_PERMISSIONS } from "@/server/auth/rbac";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import type { CasePayload } from "./service";

/**
 * Return (RTO) requests on courier partners that take them only in their own panel (owner 2026-12-22): Shipmozo has no
 * NDR API and left our RTO mails of 16-21 Dec unanswered, while "Return" on their NDR page opens a ticket at once.
 * Wherever the customer asks (NDR page, ticket, chat, WhatsApp, AI call), the request waits in Admin → NDR / RTO →
 * "Push to courier" until staff mark it pushed, and staff are told at once: admin bell + push on their phone. No email.
 */
/** Steps for a re-attempt (and a new address, typed in the same form) in the same panel. */
export const PANEL_REATTEMPT: typeof PANEL_RETURN = {
  shipmozo: { label: "Shipmozo", url: "https://panel.shipmozo.com/shipments/ndr", how: "find the AWB, then Action → Re-Attempt. If it says “Order not available for reattempt”, open Tickets → Raise Ticket → Reattempt shipment" },
  shipmozo_plus: { label: "Shipmozo Plus (second login)", url: "https://panel.shipmozo.com/shipments/ndr", how: "find the AWB, then Action → Re-Attempt. If it says “Order not available for reattempt”, open Tickets → Raise Ticket → Reattempt shipment" },
};
export const PANEL_RETURN: Record<string, { label: string; url: string; how: string }> = {
  shipmozo: { label: "Shipmozo", url: "https://panel.shipmozo.com/shipments/ndr", how: "find the AWB, then Action → Return → “Yes, Return”" },
  shipmozo_plus: { label: "Shipmozo Plus (second login)", url: "https://panel.shipmozo.com/shipments/ndr", how: "find the AWB, then Action → Return → “Yes, Return”" },
};
const QUEUE = "/admin/ndr/?queue=push";
const OVER = ["delivered", "cancelled", "lost"];

type Sh = { id: string; orgId: string; provider: string; awb: string | null };

export async function phones(title: string, body: string, key: string, href = QUEUE) {
  const db = await getDb();
  const staff = await db.select({ id: schema.users.id, role: schema.users.staffRole }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  const who = staff.filter((u) => u.role && ROLE_PERMISSIONS[u.role as keyof typeof ROLE_PERMISSIONS]?.includes("tickets.write")).map((u) => u.id);
  const { notify } = await import("@/server/crm-app/notify");
  await notify(who, "escalation", title, body, href, key);
}

/**
 * A re-attempt or new address that no API could pass on (owner 2026-12-22: requests waited in the queue for days while the
 * courier used up its attempts): bell + phone push at once, once per failed attempt, for every partner.
 */
export async function alertPanelReattempt(sh: Sh, caseId: string, kind: "reattempt" | "update_address", saidBy = "", again = "") {
  try {
    const db = await getDb();
    const [o] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, sh.orgId));
    const p = PANEL_REATTEMPT[sh.provider], what = kind === "reattempt" ? "Re-attempt" : "New address";
    const title = `${what}: ${p ? `press Re-Attempt in the ${p.label} panel` : "pass it to the courier"} — AWB ${sh.awb ?? ""} (${o?.name ?? "customer"})${saidBy}`.slice(0, 200);
    const made = await db.insert(schema.staffAlerts).values({ id: `ndrp_${caseId}${again ? `_${again}` : ""}`, kind: "ndr_push", title, href: QUEUE, perm: "shipments.read" }).onConflictDoNothing().returning({ id: schema.staffAlerts.id });
    if (!made.length) return false;
    await phones(p ? `${what}: press Re-Attempt in ${p.label}` : `${what}: pass it to the courier`, `AWB ${sh.awb ?? ""} · ${o?.name ?? "customer"}. Do it today, before the courier sends it back.`, `ndr-panel:${caseId}${again ? `:${again}` : ""}`);
    return true;
  } catch (e) { console.error("[reattempt alert]", (e as Error).message); return false; }
}

/** Bell + phone push, once per shipment. An alert that fails never stops the request itself. */
export async function alertPanelReturn(sh: Sh) {
  const p = PANEL_RETURN[sh.provider];
  if (!p) return false;
  try {
    const db = await getDb();
    const [o] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, sh.orgId));
    const title = `RTO: press Return in the ${p.label} panel — AWB ${sh.awb ?? ""} (${o?.name ?? "customer"})`.slice(0, 200);
    const made = await db.insert(schema.staffAlerts).values({ id: `rtop_${sh.id}`, kind: "rto_panel", title, href: QUEUE, perm: "shipments.read" }).onConflictDoNothing().returning({ id: schema.staffAlerts.id });
    if (!made.length) return false;
    await phones(`RTO: press Return in ${p.label}`, `AWB ${sh.awb ?? ""} · ${o?.name ?? "customer"}. ${p.label} takes returns only in its panel.`, `rto-panel:${sh.id}`);
    return true;
  } catch (e) { console.error("[rto panel alert]", (e as Error).message); return false; }
}

/** A re-attempt asked for on a ticket / chat: the open failed attempt joins the push queue. Nothing without one, or when it is asked already. */
export async function queuePanelReattempt(shipmentId: string) {
  try {
    const db = await getDb();
    const C = schema.ndrCases;
    const [sh] = await db.select({ provider: schema.shipments.provider, status: schema.shipments.status }).from(schema.shipments).where(eq(schema.shipments.id, shipmentId));
    if (!sh || !PANEL_REATTEMPT[sh.provider] || sh.status !== "ndr") return false;
    const [c] = await db.select({ id: C.id, status: C.status }).from(C).where(and(eq(C.shipmentId, shipmentId), eq(C.kind, "ndr"))).orderBy(desc(C.createdAt)).limit(1);
    if (c?.status !== "open") return false;
    const { requestNdrAction } = await import("./service");
    return (await requestNdrAction({ caseId: c.id, kind: "reattempt", source: "client", mail: false })).ok;
  } catch (e) { console.error("[reattempt queue]", shipmentId, (e as Error).message); return false; }
}

/** An RTO asked for on a ticket / chat, or raised by staff as a complaint: put it in the push queue and tell staff. */
export async function queuePanelReturn(shipmentId: string) {
  try {
    const db = await getDb();
    const C = schema.ndrCases;
    const [sh] = await db.select({ id: schema.shipments.id, orgId: schema.shipments.orgId, provider: schema.shipments.provider, awb: schema.shipments.awb, status: schema.shipments.status })
      .from(schema.shipments).where(eq(schema.shipments.id, shipmentId));
    if (!sh?.awb || !PANEL_RETURN[sh.provider] || OVER.includes(sh.status) || sh.status.startsWith("rto")) return false;
    const [c] = await db.select().from(C).where(and(eq(C.shipmentId, shipmentId), eq(C.kind, "ndr"))).orderBy(desc(C.createdAt)).limit(1);
    if (c?.requestedAction === "rto" && ["action_requested", "acknowledged"].includes(c.status)) return false; // waiting already, or done
    if (c?.status === "open") {
      const { requestNdrAction } = await import("./service");
      return (await requestNdrAction({ caseId: c.id, kind: "rto", source: "client", mail: false })).ok;
    }
    // no failed attempt on record, or an earlier re-attempt request: the return replaces it
    const payload: CasePayload = { ...((c?.requestPayload ?? {}) as CasePayload), source: "client", manual: true, pushedAt: undefined };
    if (c) {
      const u = await db.update(C).set({ status: "action_requested", requestedAction: "rto", requestPayload: payload }).where(and(eq(C.id, c.id), eq(C.status, c.status))).returning({ id: C.id });
      if (!u.length) return false;
    } else await db.insert(C).values({ id: newId("ndr"), orgId: sh.orgId, shipmentId, kind: "ndr", reason: "Return asked for by the customer", status: "action_requested", requestedAction: "rto", requestPayload: payload });
    await audit({ actorKind: "system", orgId: sh.orgId, action: "ndr.rto", targetType: "shipment", targetId: shipmentId, details: { source: "ticket" } });
    await alertPanelReturn(sh);
    return true;
  } catch (e) { console.error("[rto panel queue]", shipmentId, (e as Error).message); return false; }
}
