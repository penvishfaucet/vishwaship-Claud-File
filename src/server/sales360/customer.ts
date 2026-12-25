import "server-only";
import { and, asc, count, desc, eq, gte, max, ne, sql } from "drizzle-orm";
import { lowestMargin } from "@/lib/sales360-access";
import { formatINR } from "@/lib/money";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { dbLedgerStore } from "@/server/ledger/db-store";
import { InsufficientBalanceError, credit, debit } from "@/server/ledger/wallet";
import { baseUpliftFor, CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY, pickMarkup } from "@/server/pricing/engine";
import { accountPriceList, activatePriceList, defaultPriceList, LIST_KEYS, type PriceList, priceLists } from "@/server/pricing/price-lists";
import { accountRate } from "@/server/pricing/account-rates";
import { saveClientMargins } from "@/server/pricing/rules";
import { loadMarkupRows, nonKycRule } from "@/server/quotes/service";
import { type KycDecision, reviewKycDocument } from "@/server/kyc-review";
import { type MyAccess, needAccess } from "./access";
import { type Actor, S360Error, namesOf } from "./core";
import { quoteSettings } from "./quotes";

/**
 * Sales360 → Customer profile (owner 2026-12-15): rate plan, margins, wallet credit / debit and KYC of one customer,
 * from the lead card. Nothing new is calculated here: it calls the same price-list, margin, ledger and KYC functions
 * as Admin → Customers, after the authority check in access.ts.
 */
export async function customerProfile(a: Actor, orgId: string) {
  await needAccess(a, orgId, "profile");
  const db = await getDb();
  const O = schema.orgs, S = schema.shipments, R = schema.recharges, L = schema.crmLeads, W = schema.wallets;
  const [org] = await db.select().from(O).where(eq(O.id, orgId));
  const [users, [wallet], [ship], [rech], leads] = await Promise.all([
    db.select({ name: schema.users.name, email: schema.users.email, mobile: schema.users.mobile }).from(schema.users).where(and(eq(schema.users.orgId, orgId), eq(schema.users.kind, "customer"))).orderBy(asc(schema.users.createdAt)).limit(3),
    db.select().from(W).where(eq(W.orgId, orgId)),
    db.select({ n: count(), last: max(S.createdAt) }).from(S).where(and(eq(S.orgId, orgId), sql`${S.status} not in ('cancelled', 'booking_failed')`)),
    db.select({ n: count(), paise: sql<number>`coalesce(sum(${R.amountPaise}), 0)::bigint` }).from(R).where(and(eq(R.orgId, orgId), eq(R.status, "credited"), ne(R.method, "demo"))),
    db.select({ id: L.id, no: L.leadNo, to: L.assignedTo }).from(L).where(eq(L.orgId, orgId)).orderBy(desc(L.createdAt)).limit(3),
  ]);
  const names = await namesOf([org.salesUserId, ...leads.map((l) => l.to)]);
  return {
    rate: await accountRate(orgId), org, users, leads: leads.map((l) => ({ ...l, owner: l.to ? names.get(l.to) ?? "Staff" : "Unassigned" })), salesOwner: org.salesUserId ? names.get(org.salesUserId) ?? "Staff" : null,
    wallet: { posted: wallet?.postedPaise ?? 0, reserved: wallet?.reservedPaise ?? 0, available: (wallet?.postedPaise ?? 0) - (wallet?.reservedPaise ?? 0) },
    shipments: Number(ship?.n ?? 0), lastShipment: ship?.last ?? null, recharges: Number(rech?.n ?? 0), rechargedPaise: Number(rech?.paise ?? 0),
  };
}

// ---------------- pricing ----------------
const inputKeys = [...CLIENT_MARGIN_PROVIDERS.map((p) => p.key), GLOBAL_MARKUP_KEY];
const labelOf = (k: string) => LIST_KEYS.find((x) => x.key === k)?.label ?? k;

/** The couriers of a list that sit below the lowest margin a granted person may give. */
const tooLow = (l: Pick<PriceList, "margins">, def: PriceList, floorBps: number) => LIST_KEYS.filter(({ key }) => l.margins[key] < lowestMargin(floorBps, def.margins[key])).map((x) => x.label);

/**
 * May this person activate this list? Owner 2026-12-26: the "Rate plans + links" switch covers every zone-wise plan
 * (Gold, Gold Plus, Smart Saver) as the owner made it. With only the older Pricing switch a list below the minimum
 * margin stays with the owner.
 */
function planBlock(m: MyAccess, l: PriceList, def: PriceList, floorBps: number): string[] | null {
  if (!m.limited.pricing || l.isDefault || (m.plan && l.kind === "zone")) return null;
  if (!m.pricing) return [];
  const low = tooLow(l, def, floorBps);
  return low.length ? low : null;
}

export async function customerPricing(a: Actor, orgId: string) {
  const m = await needAccess(a, orgId, ["plan", "pricing"]);
  const { orgSetting } = await import("@/server/couriers");
  const [rows, lists, on, def, qs, nk, flat] = await Promise.all([loadMarkupRows(), priceLists(), accountPriceList(orgId), defaultPriceList(), quoteSettings(), nonKycRule(orgId), orgSetting<{ enabled?: boolean }>(orgId, "flat_plan")]);
  const now = new Date();
  const own = (key: string) => rows.filter((r) => r.orgId === orgId && r.provider === key && !r.clearedAt && r.effectiveFrom <= now).sort((x, y) => y.version - x.version)[0];
  const margins = CLIENT_MARGIN_PROVIDERS.map((p) => ({
    key: p.key, label: p.label, ownBps: (own(p.key) ?? (p.adapter !== p.key ? own(p.adapter) : undefined))?.bps ?? null,
    defaultBps: def.margins[p.key], nowBps: nk ? nk.bps : pickMarkup(rows, p.adapter, p.mode, orgId, now).bps, upliftBps: baseUpliftFor(p.adapter, p.mode),
    lowestBps: m.limited.pricing ? lowestMargin(qs.floorBps, def.margins[p.key]) : 0,
  }));
  margins.push({ key: GLOBAL_MARKUP_KEY, label: "All other couriers", ownBps: own(GLOBAL_MARKUP_KEY)?.bps ?? null, defaultBps: def.margins[GLOBAL_MARKUP_KEY], nowBps: own(GLOBAL_MARKUP_KEY)?.bps ?? def.margins[GLOBAL_MARKUP_KEY], upliftBps: 0,
    lowestBps: m.limited.pricing ? lowestMargin(qs.floorBps, def.margins[GLOBAL_MARKUP_KEY]) : 0 });
  return {
    lists: lists.map((l) => ({ id: l.id, name: l.name, kind: l.kind, isDefault: l.isDefault, active: on?.id === l.id, ownerOnly: planBlock(m, l, def, qs.floorBps) !== null })).filter((l) => m.pricing || !l.ownerOnly || l.active),
    activeName: on?.name ?? null, flatOn: !!flat?.enabled, /** A person with only the plan switch never sees or changes a %. */ canMargins: m.pricing, margins: m.pricing ? margins : [], nonKycBps: nk?.bps ?? null, limited: m.limited.pricing, floorBps: qs.floorBps,
  };
}

export async function activateRatePlan(a: Actor, orgId: string, listId: string) {
  const m = await needAccess(a, orgId, ["plan", "pricing"]);
  const l = (await priceLists()).find((x) => x.id === listId);
  if (!l) throw new S360Error("This rate plan no longer exists — refresh the page", "not_found");
  const low = planBlock(m, l, await defaultPriceList(), (await quoteSettings()).floorBps);
  if (low) throw new S360Error(`Only the owner can activate “${l.name}”${low.length ? `: below the minimum margin for ${low.slice(0, 3).join(", ")}` : ""}`, "forbidden");
  const r = await activatePriceList(orgId, listId, a.userId);
  return `“${r.name}” is active now — the customer's calculator, booking and rate PDF use it.`;
}

/** Own margin per courier in bps (null = back to the default). Only the couriers that change are checked and saved. */
export async function saveMargins(a: Actor, orgId: string, wanted: Record<string, number | null>) {
  const m = await needAccess(a, orgId, "pricing");
  const cur = await customerPricing(a, orgId);
  const change: Array<{ key: string; bps: number | null }> = [];
  for (const key of inputKeys) {
    if (!(key in wanted)) continue;
    const row = cur.margins.find((x) => x.key === key)!, bps = wanted[key];
    if (bps === row.ownBps) continue;
    if (bps !== null && (!Number.isInteger(bps) || bps < 0 || bps > 50_000)) throw new S360Error(`${row.label}: enter 0–500%`);
    if (bps !== null && m.limited.pricing && bps < row.lowestBps) throw new S360Error(`${row.label}: the lowest margin you can give is ${row.lowestBps / 100}%. Ask the owner for less.`);
    change.push({ key, bps });
  }
  if (!change.length) return "No change — the margins were already these.";
  // an old one-for-both Shipmozo % becomes the two separate boxes (what the boxes showed is kept)
  const rows = await loadMarkupRows();
  const all = [...change];
  if (rows.some((r) => r.orgId === orgId && r.provider === "shipmozo" && !r.clearedAt)) {
    for (const key of ["shipmozo:B2B", "shipmozo:B2C"]) if (!all.some((c) => c.key === key)) all.push({ key, bps: cur.margins.find((x) => x.key === key)!.ownBps });
    all.push({ key: "shipmozo", bps: null });
  }
  await saveClientMargins(orgId, all, a.userId);
  await (await import("@/server/couriers")).saveOrgSetting(orgId, "price_list_cache", {});
  return `Margins saved: ${change.map((c) => `${labelOf(c.key)} ${c.bps === null ? "default" : `${c.bps / 100}%`}`).join(", ")}.`;
}

// ---------------- wallet ----------------
/** Start of today in IST. */
const istDay = (now: Date) => { const d = new Date(now.getTime() + 5.5 * 3600_000); d.setUTCHours(0, 0, 0, 0); return new Date(d.getTime() - 5.5 * 3600_000); };
const creditedToday = async (db: Pick<Awaited<ReturnType<typeof getDb>>, "select">, userId: string, now: Date) => {
  const E = schema.ledgerEntries;
  const [r] = await db.select({ p: sql<number>`coalesce(sum(${E.amountPaise}), 0)::bigint` }).from(E)
    .where(and(eq(E.kind, "adjustment_credit"), eq(E.refType, "staff"), eq(E.refId, userId), gte(E.createdAt, istDay(now))));
  return Number(r?.p ?? 0);
};

export async function customerWallet(a: Actor, orgId: string, now = new Date()) {
  const m = await needAccess(a, orgId, "wallet");
  const { passbookHistory } = await import("@/server/passbook");
  const items = await passbookHistory(orgId, { from: new Date(now.getTime() - 180 * 86400_000), to: new Date(now.getTime() + 86400_000), limit: 30 });
  const leftPaise = m.limited.wallet ? Math.max(0, m.walletDay * 100 - (await creditedToday(await getDb(), a.userId, now))) : null;
  return { leftPaise, dayRupees: m.limited.wallet ? m.walletDay : null, items: items.slice(0, 30) };
}

/**
 * One wallet credit or debit. `key` comes from the form, so a double tap or a retry posts once. A granted person's
 * credits of the day are counted under a lock, so two at the same moment cannot pass the limit together.
 */
export async function adjustWallet(a: Actor, orgId: string, v: { dir: "credit" | "debit"; amountPaise: number; reason: string; key: string }, now = new Date()) {
  const m = await needAccess(a, orgId, "wallet");
  const reason = v.reason.trim().slice(0, 200);
  if (!Number.isInteger(v.amountPaise) || v.amountPaise <= 0) throw new S360Error("Enter an amount");
  if (v.amountPaise > 1_00_00_000) throw new S360Error("One entry can be at most ₹1,00,000");
  if (reason.length < 5) throw new S360Error("Write the reason (5 letters or more)");
  if (!/^[\w-]{8,60}$/.test(v.key)) throw new S360Error("Refresh the page and try again");
  const db = await getDb();
  const [w] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  if (!w) throw new S360Error("This customer has no wallet", "not_found");
  const common = { walletId: w.id, amount: v.amountPaise, idempotencyKey: `adj:s360:${orgId}:${v.key}`, refType: "staff", refId: a.userId, memo: `Adjustment: ${reason}` };
  let r: Awaited<ReturnType<typeof credit>>;
  try {
    r = await db.transaction(async (tx) => {
      const store = dbLedgerStore(tx);
      if (v.dir === "credit" && m.limited.wallet) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`s360-wallet:${a.userId}`}))`);
        if (!(await store.findByIdempotencyKey(common.idempotencyKey))) {
          const left = m.walletDay * 100 - (await creditedToday(tx, a.userId, now));
          if (v.amountPaise > left) throw new S360Error(left > 0 ? `Your credit limit left for today is ${formatINR(left)}. Ask the owner for more.` : "Your credit limit for today is used up. Ask the owner.", "forbidden");
        }
      }
      return v.dir === "credit" ? credit(store, { ...common, kind: "adjustment_credit" }) : debit(store, { ...common, kind: "adjustment_debit" });
    });
  } catch (e) {
    if (e instanceof InsufficientBalanceError) throw new S360Error("The wallet does not have enough balance for this debit");
    throw e;
  }
  const done = `${formatINR(Math.abs(r.entry.amount))} ${r.entry.amount > 0 ? "credited" : "debited"}. Wallet is now ${formatINR(r.entry.balanceAfter)}.`;
  if (r.replayed) return `Already posted once: ${done}`;
  await audit({ actorUserId: a.userId, actorKind: "staff", orgId, action: `wallet.${v.dir}_adjustment`, details: { amountPaise: v.amountPaise, reason, via: "sales360" } });
  if (a.s360 !== "owner") {
    const { staffAlert } = await import("@/server/payments/recharge");
    const [o] = await db.select({ n: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
    const who = (await namesOf([a.userId])).get(a.userId) ?? "Staff";
    await staffAlert("wallet", `${who} ${v.dir === "credit" ? "credited" : "debited"} ${formatINR(v.amountPaise)} — ${o?.n ?? orgId}: ${reason}`, `/admin/customers/${orgId}/?tab=wallet`, "finance.adjust").catch((e) => console.error("[s360 wallet alert]", (e as Error).message));
  }
  return done;
}

// ---------------- KYC ----------------
export async function customerKyc(a: Actor, orgId: string) {
  const m = await needAccess(a, orgId, "kyc");
  const { can } = await import("@/server/auth/rbac");
  const db = await getDb();
  const K = schema.kycDocuments;
  const docs = await db.select().from(K).where(eq(K.orgId, orgId)).orderBy(desc(K.createdAt));
  // a manager can open the documents of a customer whose KYC was sent to them (owner 2026-12-26)
  const sent = await (await import("@/server/couriers")).orgSetting<{ to?: string }>(orgId, "kyc_request");
  const canView = m.limited.kyc || can(a.role, "kyc.documents.read") || sent?.to === a.userId;
  if (canView && docs.length) await audit({ actorUserId: a.userId, actorKind: "staff", orgId, action: "kyc.queue_viewed", details: { count: docs.length, via: "sales360" } });
  return { docs, canView, /** Approval without documents stays with the owner and KYC staff. */ canManual: !m.limited.kyc };
}
export async function reviewKyc(a: Actor, orgId: string, docId: string, status: KycDecision, reason: string) {
  await needAccess(a, orgId, "kyc");
  const r = await reviewKycDocument(docId, status, reason.trim().slice(0, 300), a.userId, orgId);
  if (!r.ok) throw r.error === "reason" ? new S360Error("Write the reason (5 letters or more) — the customer sees it") : new S360Error("Document not found", "not_found");
  return status === "approved" ? (r.orgStatus === "approved" ? "Approved. The customer's KYC is complete." : "Document approved") : status === "rejected" ? "Document rejected" : "Changes asked from the customer";
}
export async function approveKycWithoutDocs(a: Actor, orgId: string, note: string) {
  const m = await needAccess(a, orgId, "kyc");
  if (m.limited.kyc) throw new S360Error("Only the owner can approve KYC without documents", "forbidden");
  const { approveKycManually } = await import("@/server/kyc-approval");
  const r = await approveKycManually(orgId, a.userId, note.trim());
  if (!r.ok) throw new S360Error(r.message, "conflict");
  return r.message;
}
