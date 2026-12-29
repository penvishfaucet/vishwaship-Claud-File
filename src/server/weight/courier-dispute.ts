import "server-only";
import { and, count, eq, inArray } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import type { TicketAttachment } from "@/lib/support";
import { newId } from "@/server/util/ids";
import { isEmail } from "@/server/client-email";

/**
 * Admin → Weight Disputes: the courier's dispute e-mail addresses (saved once) and the one-click
 * "Send to Delhivery" that mails the client's dispute (LR, weights, reason, photo links) to the courier.
 */
const KEY = "weight_dispute_courier_mail";
export type CourierMailSettings = { to: string[]; cc: string[] };

const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? "").split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

export async function courierMailSettings(): Promise<CourierMailSettings> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const v = (r?.value ?? {}) as Partial<CourierMailSettings>;
  return { to: list(v.to).filter(isEmail), cc: list(v.cc).filter(isEmail) };
}

export async function saveCourierMailSettings(input: { to: string; cc: string }, actorUserId: string): Promise<{ ok: boolean; message: string }> {
  const to = list(input.to), cc = list(input.cc);
  const bad = [...to, ...cc].filter((x) => !isEmail(x));
  if (bad.length) return { ok: false, message: `Not an email address: ${bad.join(", ")}` };
  if (!to.length) return { ok: false, message: "Enter at least one courier email address" };
  if (to.length + cc.length > 10) return { ok: false, message: "At most 10 addresses" };
  const value = { to, cc };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId, actorKind: "staff", action: "weight_dispute.courier_mail_saved", targetType: "setting", targetId: KEY, details: { to: to.length, cc: cc.length } });
  return { ok: true, message: "Saved" };
}

type Ev = { label?: string; by?: string; note?: string; claimedGrams?: number; urls?: string[]; at?: string; to?: string[] };

/** Photos the client uploaded: they need our login to open, so they go with the mail as attachments (10 MB in all). */
async function disputePhotos(d: { id: string; orgId: string; shipmentId: string }, urls: string[]) {
  const { getPrivate } = await import("@/server/storage");
  const out: Array<{ filename: string; content: string; file: TicketAttachment }> = [];
  let size = 0;
  const { photoIdOf, photosOf } = await import("./parcel-photos");
  const parcel = urls.some(photoIdOf) ? await photosOf(d.shipmentId) : []; // taken by the customer before pickup
  for (const u of urls) {
    const pp = parcel.find((x) => x.id === photoIdOf(u));
    if (pp) {
      try {
        const b = await getPrivate(pp.fileKey), ext = pp.fileKey.split(".").pop()!, name = `${pp.kind}-photo-${out.length + 1}.${ext}`;
        if (size + b.length > 10 * 1024 * 1024) break;
        size += b.length;
        out.push({ filename: name, content: b.toString("base64"), file: { key: pp.fileKey, name, mime: pp.mime, size: b.length, kind: "image" } });
      } catch (e) { console.error("[weight dispute photo]", d.id, (e as Error).message); }
      continue;
    }
    const f = u.startsWith(`/api/portal/disputes/${d.id}/evidence?f=`) ? u.split("?f=")[1] : "";
    if (!/^[A-Za-z0-9]{6,40}\.(jpg|png|webp|pdf)$/.test(f)) continue;
    try {
      const b = await getPrivate(`dispute-evidence/${d.orgId}/${d.id}/${f}`);
      if ((size += b.length) > 10 * 1024 * 1024) break;
      const ext = f.split(".").pop()!, name = `photo-${out.length + 1}.${ext}`;
      out.push({ filename: name, content: b.toString("base64"), file: { key: `dispute-evidence/${d.orgId}/${d.id}/${f}`, name, mime: ext === "pdf" ? "application/pdf" : ext === "jpg" ? "image/jpeg" : `image/${ext}`, size: b.length, kind: ext === "pdf" ? "document" : "image" } });
    } catch (e) { console.error("[weight dispute photo]", d.id, (e as Error).message); }
  }
  return out;
}

/** Mail the client's dispute to the courier (each saved address + CC). By itself when the client raises it (actorUserId null), or by staff. Recorded on the discrepancy; can be re-sent. */
export async function sendDisputeToCourier(id: string, actorUserId: string | null): Promise<{ ok: boolean; message: string }> {
  const db = await getDb();
  const [row] = await db.select({ d: schema.weightDisputes, s: schema.shipments }).from(schema.weightDisputes)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.weightDisputes.shipmentId)).where(eq(schema.weightDisputes.id, id));
  if (!row) return { ok: false, message: "Dispute not found" };
  const { d, s } = row;
  const saved = await courierMailSettings();
  // a partner with its own complaint address (Support Agent → Escalation contacts) gets its own disputes; the box above is Delhivery's
  const { recipientsFor } = await import("@/server/support-agent/agent");
  let own = await recipientsFor(s.provider, s.carrierCode);
  if (!own.to.length && s.provider === "shipmozo_plus") own = await recipientsFor("shipmozo", s.carrierCode); // our second account at the same company
  const join = (to: string[], cc: string[]) => ({ to, cc: [...new Set(cc)].filter((x) => !to.includes(x)) });
  const cfg = s.provider.startsWith("delhivery") && saved.to.length ? join(saved.to, [...saved.cc, ...own.to, ...own.cc]) : own.to.length ? join(own.to, [...own.cc, ...saved.cc]) : { to: [], cc: [] }; // never another partner's address
  const ev = (d.evidence as Ev[]) ?? [];
  const seller = [...ev].reverse().find((e) => e.by === "seller");
  const links = (seller?.urls ?? []).filter((u) => /^https?:/i.test(u)), photos = await disputePhotos(d, seller?.urls ?? []);
  const attachments = photos.map(({ filename, content }) => ({ filename, content }));
  const kg = (g?: number) => (g ? `${(g / 1000).toFixed(2)} kg` : "—");
  const lr = s.lrNumber ?? s.awb ?? "";
  const { accountLines, getAgentSettings } = await import("@/server/support-agent/agent");
  const account = accountLines(s.provider, await getAgentSettings());
  const vars = {
    lr_number: lr, courier_name: s.carrierName,
    booked_weight: kg(d.bookedChargeableGrams ?? d.declaredGrams), courier_weight: kg(d.carrierGrams),
    claimed_weight: seller?.claimedGrams ? kg(seller.claimedGrams) : kg(d.bookedChargeableGrams ?? d.declaredGrams),
    reason: seller?.note ?? "The shipper confirms the booked weight and dimensions are correct.",
    photo_links: ([...links, attachments.length ? `${attachments.length} file(s) attached` : ""].filter(Boolean).join("\n") || "(photos available on request)") + (account ? `\n\n${account}` : ""),
  };
  const note = async (to: string[], esc?: string | null) => {
    await db.update(schema.weightDisputes).set({ evidence: [...ev, { label: `Sent to ${s.carrierName}`, by: "vishwaship", at: new Date().toISOString(), to }], ...(esc ? { calc: { ...(d.calc as object), disputeEsc: esc } } : {}) }).where(eq(schema.weightDisputes.id, id));
    await audit({ actorUserId, actorKind: actorUserId ? "staff" : "system", orgId: d.orgId, action: "weight_dispute.sent_to_courier", targetType: "weight_dispute", targetId: id, details: { to: to.length, escalation: esc ?? null } });
  };
  // as a complaint of the support agent: reminders go out by themselves and the courier's answer comes back to partner-answer.ts
  const { mailPartner } = await import("@/server/support-agent/agent");
  const { shipmentFacts } = await import("@/server/support-agent/context");
  const f = await shipmentFacts(s.id);
  if (f) {
    const m = await mailPartner({ f, by: actorUserId, issueType: "weight_dispute", address: cfg.to.length ? cfg : undefined, files: photos.map((p) => p.file), mail: { subject: `Weight dispute — AWB ${lr}`, body: [
      "Dear Team,", "We dispute the extra weight charge on the shipment below. Please waive it and restore the original charged weight.",
      `AWB / LR: ${lr} (${s.carrierName})\nWeight at booking: ${vars.booked_weight}\nYour revised weight: ${vars.courier_weight}\nCorrect weight as per the shipper: ${vars.claimed_weight}`,
      `Shipper's remarks: ${vars.reason}`, [...links.length ? [`Proof: ${links.join(" ")}`] : [], ...photos.length ? [`Proof attached: ${photos.length} file(s) of the packed box.`] : []].join("\n"),
      "Please confirm on this mail that the dispute is accepted and the extra charge is reversed. If you do not agree, please share your weight and dimension images."].filter(Boolean).join("\n\n") } });
    if (m.messageId) {
      const [x] = await db.select({ e: schema.supportAgentMessages.escalationId }).from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, m.messageId));
      if (m.sent) { await note([...cfg.to, ...cfg.cc], x?.e); return { ok: true, message: "Sent to the courier partner" }; }
      // the draft waits in Support Agent: raised in the panel or approved there, its answer still settles this dispute
      if (x?.e) await db.update(schema.weightDisputes).set({ calc: { ...(d.calc as object), disputeEsc: x.e } }).where(eq(schema.weightDisputes.id, id));
      if (m.held && (await getAgentSettings()).partnerMails === "digest") return { ok: true, message: m.note };
      return { ok: false, message: m.note || "It waits in Support Agent → To approve" };
    }
  }
  if (!cfg.to.length) return { ok: false, message: "No complaint email address is saved for this courier partner" };
  if (!actorUserId && (await getAgentSettings()).partnerMails !== "each") return { ok: false, message: "Mails to courier partners are paused" };
  const { sendEmail } = await import("@/server/email/service");
  const sent: string[] = [], failed: string[] = [];
  const stamp = Date.now();
  for (const to of [...cfg.to, ...cfg.cc]) {
    const r = await sendEmail({ event: "courier_weight_dispute", to, toKind: "courier", orgId: d.orgId, shipmentId: s.id, dedupeKey: `courier_weight_dispute:${id}:${to}:${stamp}`, vars, ignoreRule: true, attachments });
    (r.status === "sent" ? sent : failed).push(r.status === "sent" ? to : `${to} (${r.error ?? r.status})`);
  }
  if (!sent.length) return { ok: false, message: `Not sent: ${failed.join("; ")}` };
  await note(sent);
  return { ok: true, message: `Sent to ${sent.length} address${sent.length > 1 ? "es" : ""}${failed.length ? ` · failed: ${failed.join("; ")}` : ""}` };
}

/** The daily mail to the partner carried this shipment's dispute: recorded on it like a mail of its own. */
export async function noteDisputeInDailyMail(shipmentId: string, to: string[]) {
  const db = await getDb(), W = schema.weightDisputes;
  for (const d of await db.select({ id: W.id, orgId: W.orgId, evidence: W.evidence }).from(W).where(and(eq(W.shipmentId, shipmentId), eq(W.status, "disputed")))) {
    const by = ((d.evidence as Ev[]) ?? []).map((e) => e.by);
    if (by.lastIndexOf("vishwaship") > by.lastIndexOf("seller")) continue; // a reminder
    await db.update(W).set({ evidence: [...((d.evidence as Ev[]) ?? []), { label: "Sent to the courier (daily mail)", by: "vishwaship", at: new Date().toISOString(), to }] }).where(eq(W.id, d.id));
    await audit({ actorKind: "system", orgId: d.orgId, action: "weight_dispute.sent_to_courier", targetType: "weight_dispute", targetId: d.id, details: { to: to.length, daily: true } });
  }
}

/** One job per dispute the client raised (a second dispute on the same shipment is a new one). */
export async function queueDispute(id: string, evidence: unknown) {
  const { enqueue } = await import("@/server/jobs/runner");
  await enqueue("weight.send_dispute", { id }, { dedupeKey: `weight.send_dispute:${id}:${((evidence as Ev[]) ?? []).filter((e) => e.by === "seller").length}` });
}

/** Disputes that never left (raised before this was automatic, or the job was lost). Each is queued once. */
export async function sweepUnsentDisputes() {
  const W = schema.weightDisputes;
  for (const d of await (await getDb()).select({ id: W.id, evidence: W.evidence }).from(W).where(eq(W.status, "disputed")).limit(200)) {
    const ev = (d.evidence as Ev[]) ?? [], by = ev.map((e) => e.by);
    if (by.lastIndexOf("seller") > by.lastIndexOf("vishwaship")) await queueDispute(d.id, ev);
  }
}

/** The client raised a dispute: it goes to the courier partner by itself. When it cannot be mailed, staff is told why. */
export async function forwardDispute(id: string) {
  const r = await sendDisputeToCourier(id, null).catch((e) => ({ ok: false, message: (e as Error).message }));
  if (r.ok) return;
  await (await getDb()).insert(schema.staffAlerts).values({ id: newId("sal"), kind: "weight_dispute", href: `/admin/disputes/?id=${id}`, perm: "shipments.read",
    title: `A weight dispute could not be mailed to the courier partner: ${r.message}`.slice(0, 200) });
}

/** Sidebar badges: discrepancies awaiting the client (open) and disputes awaiting Vishwaship (disputed). */
export async function weightCounts(orgId?: string): Promise<{ open: number; disputed: number }> {
  const db = await getDb();
  const rows = await db.select({ status: schema.weightDisputes.status, n: count() }).from(schema.weightDisputes)
    .where(orgId ? and(eq(schema.weightDisputes.orgId, orgId), inArray(schema.weightDisputes.status, ["open", "disputed"])) : inArray(schema.weightDisputes.status, ["open", "disputed"]))
    .groupBy(schema.weightDisputes.status);
  const n = (k: string) => Number(rows.find((r) => r.status === k)?.n ?? 0);
  return { open: n("open"), disputed: n("disputed") };
}
