import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { formatINR } from "@/lib/money";
import { SHIPMOZO_ADAPTERS } from "@/lib/shipmozo-accounts";
import { ownerCopies, partnerLabel } from "@/lib/support-agent";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

/**
 * Did the courier partner give OUR money back for a cancelled shipment? (owner 2026-12-25: automatic for every partner)
 *
 * Every 3 hours, for shipments cancelled on our side in the last 30 days:
 *   Shipmozo, Shipmozo Plus  panel passbook (shipments/partner-cancel.ts)
 *   Velocity                 its charges per AWB
 *   QuickPost, B2B           panel passbook
 *   every other partner      its uploaded passbook or imported bill (they have no API for it)
 * Charged and not returned → the partner is asked by mail, all AWBs in one mail, again every 3 days, 3 times; then the
 * owner is told. Only a charge seen in the partner's own books counts: no line = no mail. The customer was refunded
 * already and never sees this: no ticket, no message.
 */
const S = schema.shipments, O = schema.orders, L = schema.auditLog;
const KEY = "partner_refund_check", DAY = 86400_000;
const LOOK_BACK_DAYS = 30, GRACE_DAYS = 3, ASK_AGAIN_DAYS = 3, MAX_ASKS = 3;
const ASKED = "shipment.partner_refund_asked";
/** Smaller differences are rounding. */
const MIN_PAISE = 100;

export type RefundDue = { shipmentId: string; orderId: string; orgId: string; provider: string; awb: string; orderNumber: string; paise: number };
export type RefundSource = { partner: string; ok: boolean; checked: number; message: string };
export type RefundCheck = { at: string; sources: RefundSource[]; due: RefundDue[] };
type Ship = Omit<RefundDue, "paise"> & { accountId: string; ref: string | null };

export async function lastRefundCheck(): Promise<RefundCheck | null> {
  const [r] = await (await getDb()).select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  return ((r?.value ?? {}) as { last?: RefundCheck }).last ?? null;
}

/** Cancelled here at least GRACE_DAYS ago: the partner has had time to return the charge. */
async function cancelledShips(where: ReturnType<typeof inArray>): Promise<Ship[]> {
  const rows = await (await getDb()).select({ shipmentId: S.id, orderId: S.orderId, orgId: S.orgId, provider: S.provider, awb: S.awb, ref: S.providerOrderRef, accountId: S.providerAccountId, orderNumber: O.orderNumber })
    .from(S).innerJoin(O, eq(O.id, S.orderId))
    .where(and(where, eq(S.bookingStatus, "cancelled"), isNotNull(S.awb), gte(S.createdAt, new Date(Date.now() - LOOK_BACK_DAYS * DAY)), sql`${S.createdAt} < now() - make_interval(days => ${GRACE_DAYS})`,
      sql`not exists (select 1 from audit_log l where l.target_id = ${O.id} and l.action in ('shipment.cancel', 'shipment.partner_cancelled') and l.created_at > now() - make_interval(days => ${GRACE_DAYS}))`))
    .orderBy(desc(S.createdAt)).limit(400);
  return rows.map((r) => ({ ...r, awb: r.awb! }));
}
const due = ({ accountId: _a, ref: _r, ...s }: Ship, paise: number): RefundDue => ({ ...s, paise });
const withGst = (pre: number) => pre + Math.round(pre * 0.18);

async function accounts(ships: Ship[]) {
  const A = schema.providerAccounts;
  return ships.length ? (await getDb()).select().from(A).where(inArray(A.id, [...new Set(ships.map((s) => s.accountId))])) : [];
}

type Found = { checked: number; due: RefundDue[] };
async function velocity(): Promise<Found> {
  const ships = await cancelledShips(inArray(S.provider, ["velocity"]));
  const { velocityShippingCharges } = await import("@/server/providers/velocity");
  const { providerContext } = await import("@/server/providers/registry");
  const out: Found = { checked: 0, due: [] };
  for (const a of await accounts(ships)) {
    const mine = ships.filter((s) => s.accountId === a.id);
    const r = await velocityShippingCharges(await providerContext(a), mine.map((s) => s.awb));
    if (!r.ok) throw new Error(r.error.message);
    for (const c of r.value) {
      const s = mine.find((x) => x.awb.toUpperCase() === c.awb.toUpperCase());
      if (!s || c.error) continue;
      out.checked++;
      const left = withGst(c.debitPreTaxPaise) - withGst(c.creditPreTaxPaise);
      if (left >= MIN_PAISE) out.due.push(due(s, left));
    }
  }
  return out;
}

async function quickpost(): Promise<Found> {
  const ships = await cancelledShips(inArray(S.provider, ["quickpost", "quickpost_b2b"]));
  if (!ships.length) return { checked: 0, due: [] };
  // a refused login is not repeated by itself (OTP, account lock): the weight list keeps the same flag
  if ((await (await import("@/server/weight/quickpost-sync")).quickpostSyncStatus())?.loginRefused) throw new Error("QuickPost refused the saved login");
  const { quickpostPassbook } = await import("@/server/providers/quickpost");
  const { providerContext } = await import("@/server/providers/registry");
  const A = schema.providerAccounts;
  const accts = (await (await getDb()).select().from(A).where(eq(A.adapter, "quickpost"))).filter((a) => a.secretsEnc);
  if (!accts.length) throw new Error("QuickPost login is not saved");
  const rows = new Map<string, { awb: string; orderId: string; paise: number }>();
  for (const a of accts) {
    const ctx = await providerContext(a);
    for (const mode of ["b2c", "cargo"] as const) {
      const r = await quickpostPassbook(ctx, mode, new Date(Date.now() - (LOOK_BACK_DAYS + 1) * DAY));
      if (!r.ok) throw new Error(r.error.message);
      for (const x of r.value) rows.set(x.id, x); // an old Cargo payment is listed in both wallets
    }
  }
  const out: Found = { checked: 0, due: [] };
  for (const s of ships) {
    const no = s.ref?.split(":")[1];
    const mine = [...rows.values()].filter((x) => x.awb.toUpperCase() === s.awb.toUpperCase() || (!!no && x.orderId === no));
    if (!mine.length) continue;
    out.checked++;
    const net = mine.reduce((t, x) => t + x.paise, 0);
    if (net <= -MIN_PAISE) out.due.push(due(s, -net));
  }
  return out;
}

/** No API: what the owner uploaded. A passbook counts only when it goes on for 3 days after the charge, a bill 3 days after its date. */
async function uploads(): Promise<Found> {
  const ships = await cancelledShips(notInArray(S.provider, [...SHIPMOZO_ADAPTERS, "velocity", "quickpost", "quickpost_b2b", "demo"]));
  if (!ships.length) return { checked: 0, due: [] };
  const db = await getDb(), P = schema.partnerStatementLines, B = schema.courierBills, BL = schema.courierBillLines;
  const ids = ships.map((s) => s.shipmentId);
  const lines = await db.select({ id: P.shipmentId, paise: P.amountPaise, at: P.at, until: sql<string>`(select max(x.at) from partner_statement_lines x where x.wallet_id = ${P.walletId})` }).from(P).where(inArray(P.shipmentId, ids));
  const bills = await db.select({ id: BL.shipmentId, paise: BL.totalPaise, kind: B.kind, at: B.docDate }).from(BL).innerJoin(B, eq(B.id, BL.billId)).where(inArray(BL.shipmentId, ids));
  const out: Found = { checked: 0, due: [] };
  for (const s of ships) {
    const p = lines.filter((x) => x.id === s.shipmentId), b = bills.filter((x) => x.id === s.shipmentId);
    if (!p.length && !b.length) continue;
    out.checked++;
    const taken = p.length ? -p.reduce((t, x) => t + x.paise, 0) : b.reduce((t, x) => t + (x.kind === "credit_note" ? -x.paise : x.paise), 0);
    const settled = p.length ? p.every((x) => new Date(x.until).getTime() >= x.at.getTime() + GRACE_DAYS * DAY) : b.every((x) => x.at.getTime() < Date.now() - GRACE_DAYS * DAY);
    if (settled && taken >= MIN_PAISE) out.due.push(due(s, taken));
  }
  return out;
}

export function refundMail(list: RefundDue[], reminder: number, account: string | null) {
  const total = list.reduce((t, x) => t + x.paise, 0), many = list.length > 1;
  return {
    subject: `${reminder ? `Reminder ${reminder}: ` : ""}Refund not received for ${many ? `${list.length} cancelled shipments` : `cancelled shipment AWB ${list[0].awb}`}`,
    text: ["Dear Team,", `The shipment${many ? "s" : ""} below ${many ? "were" : "was"} cancelled, but the shipping charge has not come back to our account with you.`,
      list.map((x, i) => `${i + 1}. AWB ${x.awb} · Order ${x.orderNumber} · ${formatINR(x.paise)}`).join("\n"), `Total: ${formatINR(total)} (incl. GST)`,
      "Please refund the full amount today and reply to this mail once it is done.", ...(account ? [account] : [])].join("\n\n"),
  };
}

async function mailPartner(provider: string, list: RefundDue[], reminder: number): Promise<boolean> {
  const agent = await import("@/server/support-agent/agent");
  const settings = await agent.getAgentSettings();
  if (!settings.enabled || settings.mode !== "auto") return false;
  const { to, cc } = await agent.recipientsFor(provider, null), box = await agent.partnerMailbox(settings);
  if (!to.length || !box) return false;
  const { newMessageId, sendFromMailbox } = await import("@/server/support-agent/mailbox");
  const m = refundMail(list, reminder, agent.accountLines(provider, settings));
  const r = await sendFromMailbox(box, { to, cc: [...cc, ...ownerCopies(settings, [box.email, ...to, ...cc])], subject: m.subject,
    text: settings.signature.trim() ? `${m.text}\n\n${settings.signature.trim()}` : m.text, messageId: newMessageId(box.email, "refund"), inReplyTo: null, references: [], attachments: [] });
  if (!r.ok) console.error("[partner refund] mail", provider, r.error);
  return r.ok;
}

/** The software could not finish it: the owner only, once per list. */
async function tellOwner(title: string) {
  const db = await getDb(), A = schema.staffAlerts, t = title.slice(0, 200);
  const [told] = await db.select({ id: A.id }).from(A).where(eq(A.title, t)).limit(1);
  if (!told) await db.insert(A).values({ id: newId("sal"), kind: "partner_wallet_problem", title: t, href: "/admin/partner-wallets/#refunds", perm: "staff.manage" });
}

/** One mail per partner for everything that is due to be asked now. */
export async function askPartners(all: RefundDue[]) {
  if (!all.length) return;
  const db = await getDb();
  const before = await db.select({ id: L.targetId, at: L.createdAt }).from(L).where(and(eq(L.action, ASKED), inArray(L.targetId, all.map((x) => x.orderId))));
  const asked = (x: RefundDue) => before.filter((b) => b.id === x.orderId).map((b) => b.at.getTime());
  const now = Date.now();
  // paused, or part of the daily mail (support-agent/digest.ts reads the same list): nothing is mailed or counted as asked here
  const s = await (await import("@/server/support-agent/agent")).getAgentSettings(), wait = s.partnerMails !== "each";
  for (const provider of [...new Set(all.map((x) => x.provider))]) {
    const ready = all.filter((x) => x.provider === provider && Math.max(0, ...asked(x)) < now - ASK_AGAIN_DAYS * DAY);
    const ask = ready.filter((x) => asked(x).length < MAX_ASKS).slice(0, 50), over = ready.filter((x) => asked(x).length >= MAX_ASKS);
    const names = (l: RefundDue[]) => `${l.length} cancelled shipment(s), ${formatINR(l.reduce((t, x) => t + x.paise, 0))}: ${l.map((x) => x.awb).join(", ")}`;
    if (over.length) await tellOwner(`${partnerLabel(provider)} has not refunded after ${MAX_ASKS} mails. ${names(over)}`);
    if (!ask.length || wait) continue;
    const reminder = Math.max(...ask.map((x) => asked(x).length));
    if (!(await mailPartner(provider, ask, reminder))) { await tellOwner(`${partnerLabel(provider)} owes a refund and could not be mailed. ${names(ask)}`); continue; }
    for (const x of ask) await audit({ actorKind: "system", orgId: x.orgId, action: ASKED, targetType: "order", targetId: x.orderId, details: { awb: x.awb, provider, paise: x.paise } });
  }
}

/** For the daily mail (support-agent/digest.ts): what may be asked for now, by the same rules as the mail above. An old list is not used. */
export async function refundsToAsk(now = new Date()): Promise<RefundDue[]> {
  const last = await lastRefundCheck();
  if (!last?.due.length || now.getTime() - new Date(last.at).getTime() > DAY) return [];
  const before = await (await getDb()).select({ id: L.targetId, at: L.createdAt }).from(L).where(and(eq(L.action, ASKED), inArray(L.targetId, last.due.map((x) => x.orderId))));
  return last.due.filter((x) => { const at = before.filter((b) => b.id === x.orderId).map((b) => b.at.getTime()); return at.length < MAX_ASKS && Math.max(0, ...at) < now.getTime() - (ASK_AGAIN_DAYS * DAY - 2 * 3600_000); });
}
export async function markRefundAsked(list: RefundDue[]) {
  for (const x of list) await audit({ actorKind: "system", orgId: x.orgId, action: ASKED, targetType: "order", targetId: x.orderId, details: { awb: x.awb, provider: x.provider, paise: x.paise, daily: true } });
}

/** The whole check. `commit: false` only reads: no mail, nothing saved, nothing closed. */
export async function checkPartnerRefunds(opts: { commit?: boolean; fetchImpl?: typeof fetch } = {}): Promise<RefundCheck> {
  const commit = opts.commit ?? true, res: RefundCheck = { at: new Date().toISOString(), sources: [], due: [] };
  const { sweepShipmozoCancels } = await import("@/server/shipments/partner-cancel");
  for (const account of SHIPMOZO_ADAPTERS) {
    try {
      const r = await sweepShipmozoCancels({ commit, account, fetchImpl: opts.fetchImpl });
      res.sources.push({ partner: partnerLabel(account), ok: r.ok, checked: r.cancelledChecked ?? 0, message: r.message }); res.due.push(...(r.refundDue ?? []));
    } catch (e) { res.sources.push({ partner: partnerLabel(account), ok: false, checked: 0, message: (e as Error).message.slice(0, 200) }); }
  }
  for (const [partner, read] of [["Velocity", velocity], ["QuickPost", quickpost], ["Other partners (uploaded bills and passbooks)", uploads]] as const) {
    try { const r = await read(); res.sources.push({ partner, ok: true, checked: r.checked, message: `${r.checked} cancelled shipment(s) found in their books, ${r.due.length} not refunded` }); res.due.push(...r.due); }
    catch (e) { res.sources.push({ partner, ok: false, checked: 0, message: (e as Error).message.slice(0, 200) }); console.error("[partner refund]", partner, (e as Error).message); }
  }
  if (!commit) return res;
  await (await getDb()).insert(schema.pricingSettings).values({ key: KEY, value: { last: res } }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: { last: res }, updatedAt: new Date() } });
  await askPartners(res.due);
  return res;
}
