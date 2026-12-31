import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { staffAlert } from "@/server/payments/recharge";
import { chargeKind, judgeLine, PROBLEM_VERDICTS, type ShipFacts, type StatementRow, type Verdict } from "@/lib/partner-statement";

/**
 * Courier partner wallets — Admin → Finance → Courier wallets (owner 2026-12-11: "yesterday Shipmozo held ₹6,000, today
 * ₹2,000 — where did ₹4,000 go? A partner must take money only for my shipments; anything else must show an error").
 *
 * Three independent checks per wallet (one wallet = the provider accounts that spend the same partner balance):
 *  1. Expected balance from VISHWASHIP's own records, never copied from the partner:
 *       opening (owner confirmed in the partner panel) + recharges / refunds / adjustments Vishwaship recorded
 *       − every booking through the wallet since the opening (courier charge + GST; FoD = the receiver pays: 0;
 *         cancelled = refunded: 0)
 *       − weight extras the courier reported (+ GST)
 *     RTO charges are not known until the partner takes them: they are an "open" estimate (forward charge + GST per
 *     returned shipment), so a lower balance they explain is not an alarm.
 *  2. The partner's balance (its API, or typed by the owner from the panel) compared with 1. Below by more than the
 *     tolerance (and more than the open RTO estimate) = "short" → bell alert.
 *  3. The partner's passbook line by line (its API or an uploaded export): every debit must be a shipment booked
 *     through this wallet at its booking cost, a weight extra on record, or an RTO of a returned shipment. Anything
 *     else (no AWB, unknown AWB, charged twice, more than the booking cost) is a problem line → bell alert, with the
 *     amount to claim back.
 */

const GST_BPS = 1800;
const withGst = (pre: number) => pre + Math.round((pre * GST_BPS) / 10_000);
type Wallet = typeof schema.partnerWallets.$inferSelect;

export class WalletError extends Error {}

export async function listWallets() {
  const db = await getDb();
  return db.select().from(schema.partnerWallets).orderBy(asc(schema.partnerWallets.label));
}

export async function getWallet(id: string): Promise<Wallet> {
  const db = await getDb();
  const [w] = await db.select().from(schema.partnerWallets).where(eq(schema.partnerWallets.id, id));
  if (!w) throw new WalletError("Wallet not found");
  return w;
}

/** Shipping provider accounts that can be put on a wallet. */
export async function shippingAccounts() {
  const db = await getDb();
  return db.select({ id: schema.providerAccounts.id, label: schema.providerAccounts.label, adapter: schema.providerAccounts.adapter, status: schema.providerAccounts.status })
    .from(schema.providerAccounts).where(eq(schema.providerAccounts.category, "shipping")).orderBy(asc(schema.providerAccounts.label));
}

const rupees = (v: unknown, what: string, allowNeg = false) => {
  const s = String(v ?? "").replace(/[,₹\s]/g, "");
  const n = Number(s);
  if (!s || !Number.isFinite(n) || (!allowNeg && n < 0) || Math.abs(n) > 1e8) throw new WalletError(`${what}: enter an amount in rupees`);
  return Math.round(n * 100);
};

/** Owner sets up / edits a wallet: the partner accounts on it and the opening balance he sees in the partner panel now. */
export async function saveWallet(actor: string, input: { id?: string; label: string; accountIds: string[]; openingRupees: unknown; openingAt?: Date; lowRupees?: unknown; toleranceRupees?: unknown; billing?: "wallet" | "postpaid"; owedRupees?: unknown }) {
  const label = input.label.trim().slice(0, 80);
  if (label.length < 2) throw new WalletError("Give the wallet a name, e.g. Shipmozo B2C");
  const accts = await shippingAccounts();
  const ids = [...new Set(input.accountIds)].filter((x) => accts.some((a) => a.id === x));
  if (!ids.length) throw new WalletError("Pick the partner account(s) that spend this wallet");
  const db = await getDb();
  const others = (await listWallets()).filter((w) => w.id !== input.id && w.active);
  const clash = ids.find((x) => others.some((w) => w.providerAccountIds.includes(x)));
  if (clash) throw new WalletError(`${accts.find((a) => a.id === clash)?.label ?? clash} is already on another wallet`);
  // Postpaid (the partner bills us): the owner types what Vishwaship owes now (unpaid bills); the balance is its minus.
  const postpaid = input.billing === "postpaid";
  const value = {
    label, providerAccountIds: ids, billing: postpaid ? "postpaid" as const : "wallet" as const,
    openingPaise: postpaid ? -rupees(input.owedRupees, "Unpaid bills now") : rupees(input.openingRupees, "Balance in the partner panel now", true), openingAt: input.openingAt ?? new Date(),
    lowBalancePaise: postpaid ? 0 : input.lowRupees == null || String(input.lowRupees).trim() === "" ? 200_000 : rupees(input.lowRupees, "Low balance alert"),
    tolerancePaise: input.toleranceRupees == null || String(input.toleranceRupees).trim() === "" ? 1_000 : rupees(input.toleranceRupees, "Allowed difference"),
  };
  const id = input.id ?? newId("pwl");
  if (input.id) await db.update(schema.partnerWallets).set(value).where(eq(schema.partnerWallets.id, id));
  else await db.insert(schema.partnerWallets).values({ id, ...value });
  await audit({ actorUserId: actor, actorKind: "staff", action: input.id ? "partner_wallet.update" : "partner_wallet.create", targetType: "partner_wallet", targetId: id, details: { ...value, openingAt: value.openingAt.toISOString() } });
  return id;
}

/** A recharge the owner made into the partner wallet (or a refund / adjustment the partner gave). */
export async function addMove(actor: string, walletId: string, input: { kind: "recharge" | "refund" | "adjustment"; rupees: unknown; at?: Date; reference?: string; note?: string }) {
  await getWallet(walletId);
  const amount = rupees(input.rupees, "Amount", input.kind === "adjustment");
  if (amount === 0) throw new WalletError("Amount cannot be 0");
  const db = await getDb();
  const id = newId("pwm");
  await db.insert(schema.partnerWalletMoves).values({ id, walletId, kind: input.kind, amountPaise: input.kind === "adjustment" ? amount : Math.abs(amount), at: input.at ?? new Date(),
    reference: input.reference?.trim().slice(0, 80) || null, note: input.note?.trim().slice(0, 200) || null, createdBy: actor });
  await audit({ actorUserId: actor, actorKind: "staff", action: `partner_wallet.${input.kind}`, targetType: "partner_wallet", targetId: walletId, details: { amountPaise: amount, reference: input.reference ?? null } });
  return id;
}

export type Expected = {
  openingPaise: number; movesPaise: number; recharges: number; bookings: number; bookingsPaise: number; cancelled: number; fod: number;
  weightPaise: number; weightCount: number; rtoCount: number; rtoOpenPaise: number;
  /** What the wallet should hold now, RTO charges not counted. */
  expectedPaise: number;
};

type ShipRow = ShipFacts & { awb: string | null; lr: string | null; createdAt: Date; cancelAt: Date | null; customer: string; carrier: string; orderNo: string };

/**
 * Shipments booked through the wallet's accounts from `since` (default: 60 days before the opening, so a weight charge or
 * a cancellation refund that lands after the opening for an older booking is still matched) up to `until`.
 */
async function walletShipments(w: Wallet, until: Date, since = new Date(w.openingAt.getTime() - 60 * 86400_000)): Promise<ShipRow[]> {
  const db = await getDb();
  if (!w.providerAccountIds.length) return [];
  const res = await db.execute(sql`
    select s.id, upper(s.awb) as awb, upper(s.lr_number) as lr, s.status, s.freight_payer, coalesce(s.carrier_charge_paise, s.cost_paise) as charge, s.created_at,
      s.carrier_name, o.order_number, g.business_name,
      case when s.status = 'cancelled' then coalesce((select min(e.occurred_at) from shipment_events e where e.shipment_id = s.id and e.status = 'cancelled'), s.last_event_at, s.created_at) end as cancel_at,
      coalesce((select sum(case when wd.status = 'waived' or wd.calc->>'fod' = 'true' then 0 else greatest(coalesce(wd.courier_extra_paise, (wd.calc->>'extraCostPreTax')::numeric, 0),
        coalesce((wd.calc->'pendingRevision'->>'extraCostPreTax')::numeric, 0), coalesce((wd.calc->'courierCost'->>'extraCostPreTax')::numeric, 0)) end)
        from weight_disputes wd where wd.shipment_id = s.id), 0) as weight_pre
    from shipments s left join orders o on o.id = s.order_id left join orgs g on g.id = s.org_id
    where s.provider_account_id in (${sql.join(w.providerAccountIds.map((x) => sql`${x}`), sql`, `)})
      and (s.booking_status = 'confirmed' or (s.booking_status = 'cancelled' and coalesce(s.awb, s.lr_number) is not null)) -- a cancelled booking had its AWB: charged, then refunded
      and s.created_at >= ${since} and s.created_at <= ${until}`);
  const rows = ((res as unknown as { rows?: Record<string, unknown>[] }).rows ?? (res as unknown as Record<string, unknown>[]));
  return rows.map((x) => {
    const fod = String(x.freight_payer) === "receiver";
    const status = String(x.status);
    return {
      shipmentId: String(x.id), awb: (x.awb as string | null) ?? null, lr: (x.lr as string | null) ?? null, createdAt: new Date(x.created_at as string),
      forwardPaise: fod ? 0 : withGst(Number(x.charge ?? 0)), cancelled: status === "cancelled", rto: status.startsWith("rto"),
      weightPaise: withGst(Math.round(Number(x.weight_pre ?? 0))),
      cancelAt: x.cancel_at ? new Date(x.cancel_at as string) : null, customer: String(x.business_name ?? ""), carrier: String(x.carrier_name ?? ""), orderNo: String(x.order_number ?? ""),
    };
  });
}

export type LedgerKind = "opening" | "booking" | "cancel_refund" | "weight" | "recharge" | "refund" | "adjustment" | "cashback";
export type LedgerLine = { at: Date; kind: LedgerKind; amountPaise: number; balancePaise: number; awb: string | null; shipmentId: string | null; text: string; customer?: string };

/** Weight extras the courier reported, one line per dispute, dated when Vishwaship recorded it (≈ when the partner took it). */
async function weightEvents(w: Wallet, since: Date, until: Date) {
  const db = await getDb();
  if (!w.providerAccountIds.length) return [];
  const res = await db.execute(sql`
    select wd.id, wd.created_at, s.id as shipment_id, upper(coalesce(s.awb, s.lr_number)) as awb, g.business_name,
      greatest(coalesce(wd.courier_extra_paise, (wd.calc->>'extraCostPreTax')::numeric, 0), coalesce((wd.calc->'pendingRevision'->>'extraCostPreTax')::numeric, 0),
        coalesce((wd.calc->'courierCost'->>'extraCostPreTax')::numeric, 0)) as pre
    from weight_disputes wd join shipments s on s.id = wd.shipment_id left join orgs g on g.id = s.org_id
    where s.provider_account_id in (${sql.join(w.providerAccountIds.map((x) => sql`${x}`), sql`, `)})
      and wd.status <> 'waived' and coalesce(wd.calc->>'fod', 'false') <> 'true' and wd.created_at >= ${since} and wd.created_at <= ${until}`);
  const rows = ((res as unknown as { rows?: Record<string, unknown>[] }).rows ?? (res as unknown as Record<string, unknown>[]));
  return rows.map((x) => ({ at: new Date(x.created_at as string), shipmentId: String(x.shipment_id), awb: (x.awb as string | null) ?? null, customer: String(x.business_name ?? ""), paise: withGst(Math.round(Number(x.pre ?? 0))) }))
    .filter((x) => x.paise > 0);
}

/**
 * Vishwaship's own passbook of the partner wallet (owner 2026-12-11: "calculate what the balance should be — don't copy
 * the partner's figure"): the confirmed opening, then every booking (cost + GST) as a debit, every cancellation as the
 * refund the partner owes, every weight extra, every recharge / refund / adjustment — with a running balance.
 */
export async function walletLedger(w: Wallet, until = new Date()): Promise<LedgerLine[]> {
  const db = await getDb();
  const from = w.openingAt;
  const [moves, ships, weights] = await Promise.all([
    db.select().from(schema.partnerWalletMoves).where(and(eq(schema.partnerWalletMoves.walletId, w.id), gte(schema.partnerWalletMoves.at, from))),
    walletShipments(w, until), weightEvents(w, from, until),
  ]);
  const ev: Omit<LedgerLine, "balancePaise">[] = [];
  for (const s of ships) {
    if (s.forwardPaise <= 0) continue; // FoD: the receiver pays the courier
    const who = s.customer ? ` · ${s.customer}` : "";
    if (s.createdAt >= from) ev.push({ at: s.createdAt, kind: "booking", amountPaise: -s.forwardPaise, awb: s.awb ?? s.lr, shipmentId: s.shipmentId, text: `Booking ${s.carrier}${who}`, customer: s.customer });
    if (s.cancelled && s.cancelAt && s.cancelAt >= from && s.cancelAt <= until) ev.push({ at: s.cancelAt, kind: "cancel_refund", amountPaise: s.forwardPaise, awb: s.awb ?? s.lr, shipmentId: s.shipmentId, text: `Cancelled — refund due${who}`, customer: s.customer });
  }
  for (const x of weights) ev.push({ at: x.at, kind: "weight", amountPaise: -x.paise, awb: x.awb, shipmentId: x.shipmentId, text: `Weight extra (courier re-weighed)${x.customer ? ` · ${x.customer}` : ""}`, customer: x.customer });
  for (const m of moves) if (m.at <= until) ev.push({ at: m.at, kind: m.kind as LedgerKind, amountPaise: m.amountPaise, awb: null, shipmentId: null, text: [m.kind === "recharge" ? "Recharge" : m.kind === "refund" ? "Refund from partner" : m.kind === "cashback" ? "Cashback from partner" : "Adjustment", m.reference, m.note].filter(Boolean).join(" · ") });
  ev.sort((a, b) => a.at.getTime() - b.at.getTime() || a.amountPaise - b.amountPaise);
  let bal = w.openingPaise;
  const out: LedgerLine[] = [{ at: from, kind: "opening", amountPaise: w.openingPaise, balancePaise: bal, awb: null, shipmentId: null, text: "Opening balance (confirmed in the partner panel)" }];
  for (const e of ev) { bal += e.amountPaise; out.push({ ...e, balancePaise: bal }); }
  return out;
}

/** The balance the wallet should hold by Vishwaship's records (the last line of its own passbook). */
export async function expectedBalance(w: Wallet, until = new Date()): Promise<Expected> {
  const [ledger, ships] = await Promise.all([walletLedger(w, until), walletShipments(w, until, w.openingAt)]);
  const sum = (k: LedgerKind) => ledger.filter((l) => l.kind === k).reduce((t, l) => t + l.amountPaise, 0);
  const live = ships.filter((s) => !s.cancelled);
  const rto = live.filter((s) => s.rto);
  return {
    openingPaise: w.openingPaise, movesPaise: sum("recharge") + sum("refund") + sum("adjustment") + sum("cashback"), recharges: ledger.filter((l) => l.kind === "recharge").length,
    bookings: ledger.filter((l) => l.kind === "booking").length, bookingsPaise: -sum("booking") - sum("cancel_refund"), cancelled: ledger.filter((l) => l.kind === "cancel_refund").length,
    fod: live.filter((s) => s.forwardPaise === 0).length,
    weightPaise: -sum("weight"), weightCount: ledger.filter((l) => l.kind === "weight").length, rtoCount: rto.length, rtoOpenPaise: rto.reduce((t, s) => t + s.forwardPaise, 0),
    expectedPaise: ledger[ledger.length - 1].balancePaise,
  };
}

/**
 * The money in the wallet: the last balance the partner itself showed, plus our own entries since. A balance read from the
 * partner minutes ago is taken as it is. Without any balance from the partner it is our calculation from the opening.
 */
export type Fund = { paise: number | null; basis: "live" | "since" | "calculated"; at: Date | null };
export async function walletFund(w: Wallet, ledger: LedgerLine[], until = new Date()): Promise<Fund> {
  const db = await getDb(), R = schema.partnerWalletReadings, L = schema.partnerStatementLines;
  const [r] = await db.select().from(R).where(and(eq(R.walletId, w.id), lte(R.at, until))).orderBy(desc(R.at)).limit(1);
  const [x] = await db.select({ t: sql<number>`coalesce(sum(${L.amountPaise}), 0)::bigint` }).from(L).where(and(eq(L.walletId, w.id), sql`${L.note} like 'RTO charge%'`, sql`${L.amountPaise} < 0`, gte(L.at, r?.at ?? w.openingAt), lte(L.at, until)));
  const rto = Number(x?.t ?? 0);
  if (!r) return { paise: w.openingAt <= until ? ledger[ledger.length - 1].balancePaise + rto : null, basis: "calculated", at: null };
  if (r.source === "api" && !w.lastSyncError && w.lastSyncAt && Math.abs(+until - +w.lastSyncAt) < 30 * 60_000) return { paise: r.actualPaise, basis: "live", at: w.lastSyncAt };
  return { paise: r.actualPaise + rto + ledger.filter((l) => l.kind !== "opening" && l.at > r.at).reduce((t, l) => t + l.amountPaise, 0), basis: "since", at: r.at };
}
/** Partner accounts in use whose wallet balance nobody has given yet: named on screen instead of being left out silently. */
export async function accountsWithoutWallet() {
  const A = schema.providerAccounts, used = new Set((await listWallets()).filter((w) => w.active).flatMap((w) => w.providerAccountIds));
  return (await (await getDb()).select({ id: A.id, label: A.label, adapter: A.adapter, status: A.status, secret: A.secretsEnc }).from(A).where(eq(A.category, "shipping")).orderBy(asc(A.label)))
    .filter((a) => !used.has(a.id) && a.secret && a.status !== "disabled" && a.adapter !== "demo").map(({ id, label }) => ({ id, label }));
}

/** RTO charges the partner already took (from its passbook), so they leave the "open" estimate. */
async function rtoTaken(walletId: string, since: Date) {
  const db = await getDb();
  const [r] = await db.select({ t: sql<number>`coalesce(sum(${schema.partnerStatementLines.amountPaise}), 0)::bigint`, n: sql<number>`count(distinct ${schema.partnerStatementLines.awb})::int` })
    .from(schema.partnerStatementLines).where(and(eq(schema.partnerStatementLines.walletId, walletId), sql`${schema.partnerStatementLines.note} like 'RTO charge%'`, sql`${schema.partnerStatementLines.amountPaise} < 0`, gte(schema.partnerStatementLines.at, since)));
  return { paise: -Number(r?.t ?? 0), awbs: Number(r?.n ?? 0) };
}

export type ReadingStatus = "match" | "short" | "extra";
/** Compare a partner balance with Vishwaship's figure. Short = below expected − open RTO − tolerance. */
export function compare(actual: number, expected: number, open: number, tolerance: number): { status: ReadingStatus; diff: number } {
  const diff = actual - expected;
  if (diff < -(open + tolerance)) return { status: "short", diff };
  if (diff > tolerance) return { status: "extra", diff };
  return { status: "match", diff };
}

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Record the partner's balance (API or typed by the owner) next to Vishwaship's expected figure; alert when short. */
export async function recordReading(walletId: string, actualPaise: number, source: "api" | "manual" | "statement", actor: string | null, at = new Date(), note?: string) {
  const w = await getWallet(walletId);
  const e = await expectedBalance(w, at);
  const taken = await rtoTaken(walletId, w.openingAt);
  const expected = e.expectedPaise - taken.paise;
  const open = Math.max(0, e.rtoOpenPaise - Math.min(e.rtoOpenPaise, taken.paise));
  const { status, diff } = compare(actualPaise, expected, open, w.tolerancePaise);
  const db = await getDb();
  const id = newId("pwr");
  // a balance read automatically every few minutes tells the bell only when something turned bad, not again and again
  const [prev] = source === "api" ? await db.select().from(schema.partnerWalletReadings).where(eq(schema.partnerWalletReadings.walletId, walletId)).orderBy(desc(schema.partnerWalletReadings.at)).limit(1) : [];
  await db.insert(schema.partnerWalletReadings).values({ id, walletId, at, actualPaise, expectedPaise: expected, openPaise: open, diffPaise: diff, status, source, note: note?.slice(0, 200) ?? null, createdBy: actor });
  if (actor) await audit({ actorUserId: actor, actorKind: "staff", action: "partner_wallet.reading", targetType: "partner_wallet", targetId: walletId, details: { actualPaise, expected, status } });
  if (status === "short" && prev?.status !== "short") await staffAlert("partner_wallet_short", `${w.label}: partner shows ${inr(actualPaise)}, Vishwaship expects ${inr(expected)} — ${inr(-diff - open)} unexplained`, `/admin/partner-wallets/${walletId}/`);
  if (w.billing !== "postpaid" && actualPaise < w.lowBalancePaise && !(prev && prev.actualPaise < w.lowBalancePaise)) await staffAlert("partner_wallet_low", `${w.label}: wallet low (${inr(actualPaise)}) — recharge so bookings don't fail`, `/admin/partner-wallets/${walletId}/`);
  return { id, status, diff, expected, open };
}

/** Save the partner's passbook lines (re-imports are ignored by extId) and judge every new / unchecked line. */
export async function importStatement(walletId: string, rows: StatementRow[], source: "api" | "upload", actor: string | null) {
  const w = await getWallet(walletId);
  const db = await getDb();
  let added = 0;
  for (const r of rows) {
    if (r.at < w.openingAt) continue; // before the opening: already inside the confirmed opening balance
    const ins = await db.insert(schema.partnerStatementLines).values({ id: newId("psl"), walletId, extId: r.extId.slice(0, 200), at: r.at, amountPaise: r.amountPaise,
      description: r.description?.slice(0, 300) || null, awb: r.awb, reference: r.reference, balanceAfterPaise: r.balanceAfterPaise, source })
      .onConflictDoNothing().returning({ id: schema.partnerStatementLines.id });
    added += ins.length;
  }
  const judged = await judgeWallet(w);
  if (actor) await audit({ actorUserId: actor, actorKind: "staff", action: "partner_wallet.statement_import", targetType: "partner_wallet", targetId: walletId, details: { rows: rows.length, added, problems: judged.newProblems } });
  // the latest balance in the passbook is also a reading
  const last = [...rows].filter((r) => r.balanceAfterPaise != null && r.at >= w.openingAt).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (last && added) await recordReading(walletId, last.balanceAfterPaise!, "statement", actor, last.at, "Closing balance of the latest passbook line");
  return { added, skipped: rows.length - added, ...judged };
}

/** Judge every unchecked line of a wallet in date order (so "charged twice" sees the earlier charge). */
export async function judgeWallet(w: Wallet) {
  const db = await getDb();
  const lines = await db.select().from(schema.partnerStatementLines).where(eq(schema.partnerStatementLines.walletId, w.id)).orderBy(asc(schema.partnerStatementLines.at), asc(schema.partnerStatementLines.createdAt));
  if (!lines.some((l) => l.verdict === "unchecked")) return { newProblems: 0, problemPaise: 0 };
  const ships = await walletShipments(w, new Date());
  const byAwb = new Map<string, (typeof ships)[number]>();
  for (const s of ships) { if (s.awb) byAwb.set(s.awb, s); if (s.lr) byAwb.set(s.lr, s); }
  // an AWB that exists in Vishwaship but was booked through ANOTHER account is "not ours" for this wallet; say so
  const history = new Map<string, number[]>();
  let newProblems = 0, problemPaise = 0;
  const recharges = await db.select().from(schema.partnerWalletMoves).where(eq(schema.partnerWalletMoves.walletId, w.id));
  for (const l of lines) {
    const kind = chargeKind(l.description ?? "", l.amountPaise);
    const awb = l.awb?.toUpperCase() ?? null;
    const key = `${awb}|${kind === "refund" ? "forward" : kind}`;
    const ship = awb ? byAwb.get(awb) ?? null : null;
    if (l.verdict === "unchecked") {
      const j = judgeLine({ amountPaise: l.amountPaise, description: l.description ?? "", awb }, kind, ship, history.get(key) ?? [], Math.max(100, Math.min(w.tolerancePaise, 500)));
      await db.update(schema.partnerStatementLines).set({ verdict: j.verdict, expectedPaise: j.expectedPaise, diffPaise: j.diffPaise, note: j.note, shipmentId: ship?.shipmentId ?? null })
        .where(eq(schema.partnerStatementLines.id, l.id));
      if (PROBLEM_VERDICTS.includes(j.verdict as Verdict)) { newProblems++; problemPaise += j.verdict === "over" ? -j.diffPaise : -l.amountPaise; }
      // a recharge in the passbook that the owner did not record: record it, so the expected balance includes it
      if (j.verdict === "recharge" && !recharges.some((m) => (m.kind === "recharge" || m.kind === "cashback") && Math.abs(m.amountPaise - l.amountPaise) <= 100 && Math.abs(m.at.getTime() - l.at.getTime()) < 3 * 86400_000)) {
        await db.insert(schema.partnerWalletMoves).values({ id: newId("pwm"), walletId: w.id, kind: "recharge", amountPaise: l.amountPaise, at: l.at, reference: l.reference ?? `passbook ${l.extId}`.slice(0, 80), note: "From the partner passbook", createdBy: null });
      }
      // a refund for a shipment that is not cancelled (e.g. a dispute won) is money back: count it too
      if (j.verdict === "refund" && !(ship?.cancelled)) {
        await db.insert(schema.partnerWalletMoves).values({ id: newId("pwm"), walletId: w.id, kind: "refund", amountPaise: l.amountPaise, at: l.at, reference: `passbook ${l.extId}`.slice(0, 80), note: l.description?.slice(0, 200) ?? null, createdBy: null });
      }
    }
    history.set(key, [...(history.get(key) ?? []), l.amountPaise]);
  }
  if (newProblems) await staffAlert("partner_wallet_problem", `${w.label}: ${newProblems} passbook line(s) Vishwaship did not expect — ${inr(problemPaise)} to check / claim`, `/admin/partner-wallets/${w.id}/?show=problems`);
  return { newProblems, problemPaise };
}

/** Cancelled shipments whose booking charge the partner took but has not refunded (after 3 days). */
export async function refundsMissing(w: Wallet, now = new Date()) {
  const db = await getDb();
  const ships = (await walletShipments(w, now)).filter((s) => s.cancelled && s.forwardPaise > 0 && s.createdAt.getTime() < now.getTime() - 3 * 86400_000);
  if (!ships.length) return [];
  const lines = await db.select({ awb: schema.partnerStatementLines.awb, amount: schema.partnerStatementLines.amountPaise }).from(schema.partnerStatementLines)
    .where(and(eq(schema.partnerStatementLines.walletId, w.id), inArray(schema.partnerStatementLines.shipmentId, ships.map((s) => s.shipmentId))));
  if (!lines.length) return []; // no passbook for them: cannot tell
  return ships.filter((s) => { const ls = lines.filter((l) => l.awb?.toUpperCase() === s.awb || l.awb?.toUpperCase() === s.lr); const net = ls.reduce((t, l) => t + l.amount, 0); return ls.some((l) => l.amount < 0) && net < -100; })
    .map((s) => ({ shipmentId: s.shipmentId, awb: s.awb ?? s.lr, paise: s.forwardPaise }));
}

/** Owner's note on a problem line: complaint raised / accepted / refunded. */
export async function resolveLine(actor: string, lineId: string, resolution: "complaint_raised" | "accepted" | "refunded", note?: string) {
  const db = await getDb();
  const [l] = await db.update(schema.partnerStatementLines).set({ resolution, resolvedBy: actor, resolvedAt: new Date(), ...(note ? { note: note.slice(0, 300) } : {}) })
    .where(eq(schema.partnerStatementLines.id, lineId)).returning({ walletId: schema.partnerStatementLines.walletId });
  if (!l) throw new WalletError("Line not found");
  await audit({ actorUserId: actor, actorKind: "staff", action: "partner_wallet.line_resolved", targetType: "partner_statement_line", targetId: lineId, details: { resolution } });
  return l.walletId;
}

/** Everything the page shows for one wallet. */
export async function walletView(id: string, opts: { problemsOnly?: boolean; limit?: number; withLedger?: boolean } = {}) {
  const w = await getWallet(id);
  const db = await getDb();
  const [e, taken, readings, moves, missing, ledger] = await Promise.all([
    expectedBalance(w), rtoTaken(w.id, w.openingAt),
    db.select().from(schema.partnerWalletReadings).where(eq(schema.partnerWalletReadings.walletId, id)).orderBy(desc(schema.partnerWalletReadings.at)).limit(20),
    db.select().from(schema.partnerWalletMoves).where(eq(schema.partnerWalletMoves.walletId, id)).orderBy(desc(schema.partnerWalletMoves.at)).limit(50),
    refundsMissing(w), opts.withLedger ? walletLedger(w) : Promise.resolve([] as LedgerLine[]),
  ]);
  const lines = await db.select().from(schema.partnerStatementLines)
    .where(and(eq(schema.partnerStatementLines.walletId, id), opts.problemsOnly ? and(inArray(schema.partnerStatementLines.verdict, PROBLEM_VERDICTS), isNull(schema.partnerStatementLines.resolution)) : undefined))
    .orderBy(desc(schema.partnerStatementLines.at)).limit(opts.limit ?? 300);
  const [p] = await db.select({ n: sql<number>`count(*)::int`, t: sql<number>`coalesce(sum(case when verdict = 'over' then -diff_paise else -amount_paise end), 0)::bigint` })
    .from(schema.partnerStatementLines).where(and(eq(schema.partnerStatementLines.walletId, id), inArray(schema.partnerStatementLines.verdict, PROBLEM_VERDICTS), isNull(schema.partnerStatementLines.resolution)));
  const expected = e.expectedPaise - taken.paise;
  return { wallet: w, expected: { ...e, rtoTakenPaise: taken.paise, expectedPaise: expected, openPaise: Math.max(0, e.rtoOpenPaise - Math.min(e.rtoOpenPaise, taken.paise)) },
    latest: readings[0] ?? null, readings, moves, lines, missing, ledger: [...ledger].reverse(), problems: { count: Number(p?.n ?? 0), paise: Number(p?.t ?? 0) } };
}

/** IST midnight of the day `d` falls on. */
const istDayStart = (d = new Date()) => { const ist = new Date(d.getTime() + 330 * 60_000); return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60_000); };

/**
 * Dashboard: every wallet with the money in it (walletFund), the balance it SHOULD hold by Vishwaship's own passbook,
 * today's money in / out and open problems. Total = the sum of the money in the wallets.
 */
export async function walletsOverview() {
  const db = await getDb();
  const ws = (await listWallets()).filter((w) => w.active);
  const accts = await db.select({ id: schema.providerAccounts.id, adapter: schema.providerAccounts.adapter, label: schema.providerAccounts.label }).from(schema.providerAccounts);
  const today = istDayStart();
  const out = [];
  for (const w of ws) {
    const v = await walletView(w.id, { problemsOnly: true, limit: 1, withLedger: true });
    const t = v.ledger.filter((l) => l.at >= today && l.kind !== "opening");
    const adapters = [...new Set(w.providerAccountIds.map((x) => accts.find((a) => a.id === x)?.adapter).filter(Boolean) as string[])];
    out.push({
      wallet: w, adapters, fund: await walletFund(w, [...v.ledger].reverse()), expected: v.expected.expectedPaise, open: v.expected.openPaise, latest: v.latest, problems: v.problems, missing: v.missing.length,
      today: { out: -t.filter((l) => l.amountPaise < 0).reduce((s2, l) => s2 + l.amountPaise, 0), in: t.filter((l) => l.amountPaise > 0).reduce((s2, l) => s2 + l.amountPaise, 0), bookings: t.filter((l) => l.kind === "booking").length },
      recent: v.ledger.filter((l) => l.kind !== "opening").slice(0, 3),
    });
  }
  const fundsPaise = out.filter((x) => x.wallet.billing !== "postpaid").reduce((t, x) => t + (x.fund.paise ?? 0), 0);
  /** Bill-based partners: what Vishwaship owes (unpaid bills + bookings since), shown apart from the wallet money. */
  const owedPaise = out.filter((x) => x.wallet.billing === "postpaid").reduce((t, x) => t - (x.fund.paise ?? 0), 0);
  return { wallets: out, fundsPaise, owedPaise };
}

/** Wallets of a provider account (for the automatic sync). */
export async function walletsForAccount(accountId: string) {
  const db = await getDb();
  return db.select().from(schema.partnerWallets).where(and(eq(schema.partnerWallets.active, true), sql`${schema.partnerWallets.providerAccountIds} @> ${JSON.stringify([accountId])}::jsonb`));
}

/** An uploaded passbook (CSV or Excel export from the partner panel) → statement rows. */
export async function readStatementFile(name: string, buf: ArrayBuffer) {
  let table: unknown[][];
  if (/\.(xlsx|xlsm)$/i.test(name)) {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets.find((s) => s.rowCount > 1) ?? wb.worksheets[0];
    if (!ws) throw new WalletError("The Excel file has no sheet");
    table = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = (row.values as unknown[]).slice(1).map((v) => {
        if (v && typeof v === "object" && !(v instanceof Date)) {
          const o = v as { result?: unknown; text?: unknown; richText?: Array<{ text: string }> };
          return o.result ?? o.text ?? o.richText?.map((t) => t.text).join("") ?? "";
        }
        return v;
      });
      table.push(vals);
    });
  } else if (/\.(csv|txt)$/i.test(name)) {
    const { parseCsv } = await import("@/server/orders/bulk");
    table = parseCsv(new TextDecoder().decode(buf));
  } else throw new WalletError("Upload the passbook as an Excel (.xlsx) or CSV file — an old .xls: open it and save as .xlsx");
  const { rowsFromTable } = await import("@/lib/partner-statement");
  const r = rowsFromTable(table);
  if (r.error) throw new WalletError(r.error);
  if (!r.rows.length) throw new WalletError("No transactions found in the file");
  return r;
}

/**
 * Automatic check (every 6 hours): Velocity's own per-AWB charges (Finance → Shipping charges API: every debit /
 * credit Velocity booked against an AWB, platform fees and AI-call charges included) become passbook lines and are
 * judged like an uploaded passbook. Only the change since the last read is added, so a later RTO / weight charge on
 * the same AWB shows as its own line. Partners without such an API (Shipmozo, Shypfy, Delhivery): passbook upload +
 * the balance typed from the panel. Velocity allows 5 calls a minute: at most 400 AWBs (4 calls) per run.
 */
export async function syncPartnerWallets(now = new Date()) {
  const db = await getDb();
  const out: Array<{ wallet: string; added: number; problems: number; error?: string }> = [];
  for (const w of (await listWallets()).filter((x) => x.active)) {
    const accts = w.providerAccountIds.length ? await db.select().from(schema.providerAccounts).where(inArray(schema.providerAccounts.id, w.providerAccountIds)) : [];
    const vel = accts.filter((a) => a.adapter === "velocity" && a.status !== "disabled");
    if (!vel.length) continue;
    try {
      const { velocityShippingCharges } = await import("@/server/providers/velocity");
      const { providerContext } = await import("@/server/providers/registry");
      // shipments of the last 30 days through this wallet, least recently checked first
      const ships = (await walletShipments(w, now)).filter((s) => s.awb && s.createdAt.getTime() > now.getTime() - 30 * 86400_000);
      const prior = await db.select({ awb: schema.partnerStatementLines.awb, amount: schema.partnerStatementLines.amountPaise, at: schema.partnerStatementLines.createdAt })
        .from(schema.partnerStatementLines).where(and(eq(schema.partnerStatementLines.walletId, w.id), eq(schema.partnerStatementLines.source, "api")));
      const lastSeen = new Map<string, number>(), net = new Map<string, number>();
      for (const p of prior) if (p.awb) { lastSeen.set(p.awb, Math.max(lastSeen.get(p.awb) ?? 0, p.at.getTime())); net.set(p.awb, (net.get(p.awb) ?? 0) + p.amount); }
      const pick = ships.sort((a, b) => (lastSeen.get(a.awb!) ?? 0) - (lastSeen.get(b.awb!) ?? 0)).slice(0, 400);
      if (!pick.length) continue;
      const rows: StatementRow[] = [];
      for (const acct of vel) {
        const mine = pick.filter((s) => s.awb); // the API answers only for its own AWBs
        const r = await velocityShippingCharges(await providerContext(acct), mine.map((s) => s.awb!));
        if (!r.ok) throw new Error(r.error.message);
        for (const c of r.value) {
          if (c.error) continue;
          const awb = c.awb.toUpperCase();
          const total = withGst(c.creditPreTaxPaise) - withGst(c.debitPreTaxPaise); // signed: − = taken
          const delta = total - (net.get(awb) ?? 0);
          if (Math.abs(delta) < 50) continue;
          const ship = pick.find((s) => s.awb === awb);
          const ev = [...new Set(c.events)].join(", ");
          const rto = /rto|return/i.test(ev) && (net.get(awb) ?? 0) < 0 && delta < 0;
          rows.push({ extId: `vel:${awb}:${total}`, at: (net.has(awb) ? now : ship?.createdAt) ?? now, amountPaise: delta,
            description: `Velocity ${rto ? "RTO" : delta > 0 ? "refund" : "shipment"} charges (${ev || "no event name"}), incl. 18% GST`, awb, reference: null, balanceAfterPaise: null });
        }
      }
      const res = rows.length ? await importStatement(w.id, rows, "api", null) : { added: 0, newProblems: 0 };
      await db.update(schema.partnerWallets).set({ lastSyncAt: now, lastSyncError: null }).where(eq(schema.partnerWallets.id, w.id));
      out.push({ wallet: w.label, added: res.added, problems: res.newProblems });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      await db.update(schema.partnerWallets).set({ lastSyncAt: now, lastSyncError: msg }).where(eq(schema.partnerWallets.id, w.id));
      out.push({ wallet: w.label, added: 0, problems: 0, error: msg });
    }
  }
  return out;
}

/** Daily reminder: wallets whose partner balance was not entered / read for 2 days. */
export async function staleReadingAlerts(now = new Date()) {
  const db = await getDb();
  for (const w of (await listWallets()).filter((x) => x.active && x.billing !== "postpaid")) {
    const [r] = await db.select({ at: schema.partnerWalletReadings.at }).from(schema.partnerWalletReadings).where(eq(schema.partnerWalletReadings.walletId, w.id)).orderBy(desc(schema.partnerWalletReadings.at)).limit(1);
    const last = r?.at ?? w.openingAt;
    if (now.getTime() - last.getTime() > 2 * 86400_000) await staffAlert("partner_wallet_stale", `${w.label}: type today's balance from the partner panel so Vishwaship can check it`, `/admin/partner-wallets/${w.id}/`);
  }
}
