import "server-only";
import tls from "node:tls";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Admin → Plans & renewals (owner 2026-12-12, after the Neon free-plan pause took the site down).
 * Every paid service the site needs (domains, SSL, hosting, database …) with the date it runs out. Domain and SSL
 * dates are read automatically every 6 hours (public RDAP registry, the live certificate); the rest are typed in.
 * From ALERT_BANNER_DAYS before the date a strip shows on every admin page, from ALERT_POPUP_DAYS a popup.
 * Stored in pricing_settings under RENEWALS_KEY.
 */
export const RENEWALS_KEY = "service_renewals";
export const ALERT_POPUP_DAYS = 2;
export const ALERT_BANNER_DAYS = 7;

export type RenewalKind = "domain" | "ssl" | "hosting" | "database" | "other";
export type Renewal = {
  id: string;
  name: string;
  kind: RenewalKind;
  /** YYYY-MM-DD; null = no fixed date (usage-based, monthly card payment). */
  renewsOn: string | null;
  /** auto: the date is read by the system (domain registry / certificate) from `host`. */
  auto: boolean;
  /**
   * The provider charges the saved card by itself every this many months (1 or 12): no strip or popup; one email 2 days before
   * the charge, and the date moves on by itself afterwards. The system cannot see the payment: the provider mails if it fails.
   */
  renewsEvery?: 1 | 12;
  host?: string;
  /** Where to renew it. */
  url?: string;
  note?: string;
  checkedAt?: string;
  error?: string;
  /** Emails already sent, as "<renewsOn>:<days>", so each reminder goes out once. */
  emailed?: string[];
};

const DEFAULTS: Renewal[] = [
  { id: "dom-in", name: "Domain vishwaship.in", kind: "domain", renewsOn: null, auto: true, host: "vishwaship.in", url: "https://hpanel.hostinger.com/domains" },
  { id: "dom-com", name: "Domain vishwaship.com", kind: "domain", renewsOn: null, auto: true, host: "vishwaship.com", url: "https://hpanel.hostinger.com/domains" },
  { id: "ssl-in", name: "SSL certificate vishwaship.in", kind: "ssl", renewsOn: null, auto: true, host: "vishwaship.in", note: "Renews by itself; an alert here means automatic renewal failed." },
  { id: "ssl-com", name: "SSL certificate vishwaship.com", kind: "ssl", renewsOn: null, auto: true, host: "vishwaship.com", note: "Renews by itself; an alert here means automatic renewal failed." },
  { id: "hosting", name: "Hostinger web app hosting (the website)", kind: "hosting", renewsOn: null, auto: false, url: "https://hpanel.hostinger.com/" },
  { id: "neon", name: "Neon database (all customer data)", kind: "database", renewsOn: null, auto: false, url: "https://console.neon.tech/", note: "Launch plan since 2026-12-12: billed monthly by card. If the card fails, Neon pauses the database and every page shows an error." },
];

export async function readRenewals(): Promise<Renewal[]> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, RENEWALS_KEY));
  const items = (row?.value as { items?: Renewal[] } | undefined)?.items;
  return Array.isArray(items) && items.length ? items : DEFAULTS.map((d) => ({ ...d }));
}

export async function writeRenewals(items: Renewal[]): Promise<void> {
  const db = await getDb();
  const value = { items };
  await db.insert(schema.pricingSettings).values({ key: RENEWALS_KEY, value })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
}

/** Whole days from today (IST) to the date; negative once it has passed. */
export function daysLeft(renewsOn: string | null, now = new Date()): number | null {
  if (!renewsOn || !/^\d{4}-\d{2}-\d{2}$/.test(renewsOn)) return null;
  const today = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  return Math.round((Date.parse(renewsOn + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86_400_000);
}

/** The date N months later; the 31st becomes the last day of a shorter month. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Auto-renewing services whose charge date has passed: move to the next one. */
export function rollForward(items: Renewal[], now = new Date()): void {
  for (const r of items) {
    if (r.auto || !r.renewsEvery) continue;
    const from = r.renewsOn;
    for (let i = 1; from && (daysLeft(r.renewsOn, now) ?? 0) < 0 && i <= 240; i++) r.renewsOn = addMonths(from, r.renewsEvery * i);
  }
}

export type RenewalAlert = { id: string; name: string; renewsOn: string; days: number; url?: string; level: "popup" | "banner" };

/** What the admin pages should warn about now: popup from ALERT_POPUP_DAYS, strip from ALERT_BANNER_DAYS; failed checks too. */
export function alertsFrom(items: Renewal[], now = new Date()): RenewalAlert[] {
  const out: RenewalAlert[] = [];
  for (const r of items) {
    if (r.renewsEvery) continue; // the provider renews it by itself
    const d = daysLeft(r.renewsOn, now);
    if (d === null || d > ALERT_BANNER_DAYS) continue;
    out.push({ id: r.id, name: r.name, renewsOn: r.renewsOn!, days: d, url: r.url, level: d <= ALERT_POPUP_DAYS ? "popup" : "banner" });
  }
  return out.sort((a, b) => a.days - b.days);
}

export async function renewalAlerts(): Promise<RenewalAlert[]> {
  return alertsFrom(await readRenewals());
}

// ---------- automatic dates ----------
type Fetch = typeof fetch;

/** Domain expiry from the public RDAP registry. */
/** The registry's own RDAP server for the common endings (rdap.org answers 403 to the hosting server); others via rdap.org. */
export function rdapUrl(host: string): string {
  const h = encodeURIComponent(host.toLowerCase());
  if (/\.(com|net)$/.test(host)) return `https://rdap.verisign.com/${host.endsWith(".net") ? "net" : "com"}/v1/domain/${h}`;
  if (/\.in$/.test(host)) return `https://rdap.nixiregistry.in/rdap/domain/${h}`;
  return `https://rdap.org/domain/${h}`;
}

export async function domainExpiry(host: string, f: Fetch = fetch): Promise<string> {
  const r = await f(rdapUrl(host), { headers: { accept: "application/rdap+json", "user-agent": "VishwashipRenewals/1.0" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`registry answered ${r.status}`);
  const j = (await r.json()) as { events?: Array<{ eventAction?: string; eventDate?: string }> };
  const ev = j.events?.find((e) => e.eventAction === "expiration")?.eventDate;
  if (!ev || Number.isNaN(Date.parse(ev))) throw new Error("registry has no expiry date");
  return new Date(ev).toISOString().slice(0, 10);
}

/** Expiry of the certificate the site serves now. */
export function sslExpiry(host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port: 443, servername: host, timeout: 15_000 }, () => {
      const c = sock.getPeerCertificate();
      sock.end();
      if (!c?.valid_to) return reject(new Error("no certificate"));
      resolve(new Date(c.valid_to).toISOString().slice(0, 10));
    });
    sock.on("timeout", () => { sock.destroy(); reject(new Error("timed out")); });
    sock.on("error", (e) => reject(e));
  });
}

/** Refresh the automatic dates (every 6 hours from the job sweep, and the "Check now" button). Keeps the last good date on error. */
export async function refreshRenewals(f: Fetch = fetch): Promise<Renewal[]> {
  const items = await readRenewals();
  const now = new Date().toISOString();
  for (const r of items) {
    if (!r.auto || !r.host) continue;
    try {
      r.renewsOn = r.kind === "domain" ? await domainExpiry(r.host, f) : r.kind === "ssl" ? await sslExpiry(r.host) : r.renewsOn;
      r.error = undefined;
    } catch (e) {
      r.error = (e as Error).message.slice(0, 200);
    }
    r.checkedAt = now;
  }
  rollForward(items);
  await emailRenewals(items);
  await writeRenewals(items);
  return items;
}

/** Days before the date on which the owner gets an email (and every day once the date has passed). */
export const EMAIL_DAYS = [7, 2, 1, 0];

/** Which items are due an email now (marks them; the caller saves). */
export function dueEmails(items: Renewal[], now = new Date()): Array<{ r: Renewal; days: number }> {
  const out: Array<{ r: Renewal; days: number }> = [];
  for (const r of items) {
    const d = daysLeft(r.renewsOn, now);
    if (d === null || d > EMAIL_DAYS[0]) continue;
    if (r.renewsEvery && (d < 0 || d > 2 || r.emailed?.some((k) => k.startsWith(r.renewsOn + ":")))) continue; // one reminder to keep money on the card
    // the reminder of the nearest step reached (7, 2, 1, 0), or one a day after the date
    const step = d < 0 ? d : EMAIL_DAYS.filter((x) => x >= d).pop()!;
    const key = `${r.renewsOn}:${step}`;
    if (r.emailed?.includes(key)) continue;
    r.emailed = [...(r.emailed ?? []).filter((k) => k.startsWith(r.renewsOn + ":")), key].slice(-20);
    out.push({ r, days: d });
  }
  return out;
}

const whenText = (d: number) => (d < 0 ? `ran out ${-d} day(s) ago` : d === 0 ? "runs out TODAY" : d === 1 ? "runs out TOMORROW" : `runs out in ${d} days`);

/** One email to every active owner listing the services due a reminder. Never throws. */
async function emailRenewals(items: Renewal[]) {
  try {
    const due = dueEmails(items);
    if (!due.length) return;
    const db = await getDb();
    const owners = await db.select({ id: schema.users.id, email: schema.users.email }).from(schema.users)
      .where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true), eq(schema.users.staffRole, "owner")));
    const { sendEmail } = await import("@/server/email/service");
    const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
    const list = due.map(({ r, days }) => r.renewsEvery
      ? `• ${r.name} renews by itself on ${r.renewsOn}: nothing to do, only keep enough money on the saved card`
      : `• ${r.name} ${whenText(days)} (${r.renewsOn})${r.url ? ` — renew: ${r.url}` : ""}`).join("\n");
    const tag = due.map(({ r }) => r.emailed?.at(-1)).join("|");
    for (const o of owners) {
      if (!o.email) continue;
      await sendEmail({ event: "renewal_alert", to: o.email, toKind: "client", dedupeKey: `renewal:${o.id}:${tag}`.slice(0, 190),
        vars: { count: String(due.length), renewal_list: list, link: `${base}/admin/renewals/` } });
    }
  } catch (e) {
    console.error("[renewals email]", (e as Error).message);
  }
}
