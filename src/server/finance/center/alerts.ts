import "server-only";
import { eq, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { formatINR } from "@/lib/money";
import { istYmd, periodOf } from "@/lib/fin";
import { fcPeriod, nextDue, plusDays } from "@/lib/finance-center";
import { alertOnce } from "@/server/fin/approvals";
import { byCustomer, snapshot } from "./engine";
import { findings } from "./reconcile";
import { schedules } from "./recurring";

/** Finance alerts in the staff bell, once a day. Low courier balance and unexpected deductions are told at once by the wallet check itself. */
export type AlertConfig = { off: string[]; lossPaise: number; marginPct: number; rtoPct: number; expensePct: number; codDays: number; dueDays: number };
export const ALERT_KEY = "finance_alerts";
export const ALERT_DEFAULT: AlertConfig = { off: [], lossPaise: 5_000, marginPct: 0, rtoPct: 25, expensePct: 60, codDays: 10, dueDays: 3 };
export const ALERTS: Record<string, string> = {
  margin: "Customer with a negative margin (last 30 days)", loss: "Loss-making shipments", rto: "High RTO cost", refund: "Pending refunds", expenses: "Operating expenses too high", cod: "COD overdue from couriers",
  bills: "Missing courier cost or bill", recurring: "Recurring expense coming up", sync: "Courier wallet sync failed", gst: "GST that does not add up",
};
export const alertConfig = async (): Promise<AlertConfig> => ({ ...ALERT_DEFAULT, ...(await getSetting<Partial<AlertConfig>>(ALERT_KEY, {})).value });
export async function saveAlertConfig(actor: string, c: AlertConfig) {
  const db = await getDb(), T = schema.pricingSettings;
  const [cur] = await db.select().from(T).where(eq(T.key, ALERT_KEY));
  await db.insert(T).values({ key: ALERT_KEY, value: c }).onConflictDoUpdate({ target: T.key, set: { value: c, version: (cur?.version ?? 0) + 1, updatedAt: new Date() } });
  await audit({ actorUserId: actor, actorKind: "staff", action: "finance.alert_settings", targetType: "setting", targetId: ALERT_KEY, details: { ...c } });
}
const HOME = "/admin/finance-center/";
/** Each alert has a key with its week or month in it, so the same matter is not repeated every day. */
export async function financeAlerts(now = new Date()) {
  const c = await alertConfig(), on = (k: string) => !c.off.includes(k), p = fcPeriod("last_30", now), s = await snapshot(p, "booking", { trend: false, compare: false });
  const week = plusDays(istYmd(now), -((new Date(`${istYmd(now)}T00:00:00Z`).getUTCDay() + 6) % 7)), month = periodOf(now), tell = (k: string, title: string, q: string) => alertOnce(`fc_${k}`, title, `${HOME}?${q}`, "shipments.cost.read");
  if (on("margin")) for (const x of byCustomer(s.lines)) if (x.shipments - x.cancelled >= 3 && x.marginPct != null && x.marginPct < c.marginPct) await tell(`margin:${x.id}:${week}`, `${x.name}: margin ${x.marginPct}% in 30 days (${formatINR(x.gross)})`, `tab=customers&org=${x.id}&preset=last_30`);
  if (on("rto") && s.now.directTotal > 0) { const r = s.now.direct.find((d) => d.key === "co_rto")!.paise, pct = Math.round((r * 100) / s.now.directTotal); if (pct >= c.rtoPct) await tell(`rto:${week}`, `RTO cost is ${pct}% of courier cost in 30 days (${formatINR(r)})`, "tab=shipments&group=rto&preset=last_30"); }
  if (on("expenses") && s.now.opexTotal > 0 && (s.now.gross <= 0 || (s.now.opexTotal * 100) / s.now.gross > c.expensePct)) await tell(`opex:${week}`, `Expenses ${formatINR(s.now.opexTotal)} against gross profit ${formatINR(s.now.gross)} in 30 days`, "tab=expenses&preset=last_30");
  const f = (await findings(s, now)).filter((x) => x.status !== "Resolved" && x.status !== "Disputed"), total = (l: typeof f) => formatINR(Math.abs(l.reduce((t, x) => t + x.paise, 0)));
  const group = async (k: string, checks: string[], text: (n: number, t: string) => string, min = 0) => { if (!on(k)) return; const l = f.filter((x) => checks.includes(x.check) && Math.abs(x.paise) >= min); if (l.length) await tell(`${k}:${week}`, text(l.length, total(l)), `tab=reconciliation&check=${checks[0]}&preset=last_30`); };
  await group("loss", ["loss"], (n, t) => `${n} shipment(s) made a loss in 30 days: ${t}`, c.lossPaise);
  await group("refund", ["refund_courier", "refund_customer"], (n, t) => `${n} cancelled shipment(s) with a refund pending: ${t}`);
  await group("cod", ["cod_courier"], (n, t) => `COD of ${n} parcel(s) not received from the courier in ${c.codDays} days: ${t}`);
  await group("bills", ["cost_missing"], (n) => `${n} shipment(s) have no courier cost: profit is not complete`);
  await group("gst", ["gst"], (n, t) => `GST on ${n} courier bill line(s) does not add up: ${t}`);
  if (on("recurring")) for (const x of await schedules()) { if (!x.active) continue; const d = nextDue(x, istYmd(now)); if (d && d <= plusDays(istYmd(now), c.dueDays) && !["daily", "weekly"].includes(x.frequency)) await tell(`due:${x.id}:${d}`, `${x.title}: ${formatINR(x.amountPaise + x.gstPaise)} is due on ${d}`, "tab=expenses"); }
  if (on("sync")) for (const w of ((await (await getDb()).execute(sql`select id, label, last_sync_error from partner_wallets where active and last_sync_error is not null`)) as unknown as { rows: Array<{ id: string; label: string; last_sync_error: string }> }).rows) await tell(`sync:${w.id}:${month}`, `${w.label}: balance check failed (${w.last_sync_error.slice(0, 80)})`, "tab=courier-wallets");
}
