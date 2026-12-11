import "server-only";
import { Resolver } from "node:dns/promises";
import { and, asc, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId, randomToken } from "@/server/util/ids";
import { ensureEdgeHostname, removeEdgeHostname } from "./edge";
import { storeForOrg } from "./service";

/**
 * Custom domains, bought anywhere (GoDaddy, Hostinger, Namecheap, BigRock, Cloudflare…).
 *
 * 1. Ownership: a TXT record we generate (also accepted on the domain itself, which some panels make easier).
 * 2. Routing: a CNAME to the store edge for a sub-domain (www / shop), or an A record for a bare domain when the
 *    edge has a fixed IP (STORE_A_RECORD). Without one, a bare domain is connected as www.<domain> and the merchant
 *    forwards the bare domain to it (every provider has a free "forwarding" option).
 * 3. SSL: added automatically on the edge (Cloudflare for SaaS, see ./edge.ts); without the edge, Admin sets it by hand.
 * A sweep re-checks unfinished domains every 10 minutes, so merchants do not have to keep pressing "Check".
 * Setup and provider steps: docs/STORE-CUSTOM-DOMAINS.md.
 */

export const CNAME_TARGET = () => (process.env.STORE_CNAME_TARGET || "stores.vishwaship.in").toLowerCase().replace(/\.$/, "");
export const APEX_A_RECORD = () => (process.env.STORE_A_RECORD || "").trim();
/**
 * Cloudflare IPs of the store edge (stores.vishwaship.in). A merchant points the bare domain (brand.com) here with
 * A records; Cloudflare for SaaS serves it with its own certificate, like www. Works at every DNS provider, including
 * ones that cannot forward a domain to its own www (Hostinger). Override with STORE_APEX_IPS (comma separated).
 */
export const APEX_EDGE_IPS = () => (process.env.STORE_APEX_IPS || process.env.VS_APEX_IPS_BUILD || "104.21.84.37,172.67.186.17")
  .split(",").map((x) => x.trim()).filter((x) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(x));
export const TXT_LABEL = "_vishwaship-verify";
export const TXT_NAME = (host: string) => `${TXT_LABEL}.${host}`;
export const TXT_VALUE = (token: string) => `vishwaship-verify=${token}`;
export const MAX_DOMAINS = 5;

const HOST_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PLATFORM = ["vishwaship.in", "vishwaship.com", "vishwaship.com.in", "localhost"];

/** Two-part public suffixes people in India (and nearby markets) buy under: brand.co.in is a bare domain, not a sub-domain. */
const MULTI_SUFFIX = new Set([
  "co.in", "com.in", "net.in", "org.in", "firm.in", "gen.in", "ind.in", "edu.in", "gov.in", "ac.in", "res.in", "nic.in",
  "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "com.au", "net.au", "org.au", "co.nz", "com.sg", "com.my", "co.za",
  "com.bd", "com.np", "com.pk", "com.lk", "ae.org", "com.ae", "co.ae", "com.sa", "com.br", "com.mx", "co.jp", "co.kr",
]);

export function normaliseHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
}

/** The domain the merchant bought (brand.com, brand.co.in) — the "zone" their provider's DNS page manages. */
export function registrable(host: string): string {
  const p = host.split(".");
  const n = p.length >= 3 && MULTI_SUFFIX.has(p.slice(-2).join(".")) ? 3 : 2;
  return p.slice(-n).join(".");
}

export const isApex = (host: string) => host === registrable(host);

/** What to type in the provider's "Host" / "Name" box: "@" for the domain itself, else the part before the domain. */
export function hostField(fullName: string, zone: string): string {
  return fullName === zone ? "@" : fullName.endsWith(`.${zone}`) ? fullName.slice(0, -zone.length - 1) : fullName;
}

/** The www ↔ bare pair of a host (routing accepts both once one is verified and pointed). */
function sibling(host: string): string | null {
  if (host.startsWith("www.") && isApex(host.slice(4))) return host.slice(4);
  if (isApex(host)) return `www.${host}`;
  return null;
}

export type DnsRecord = { type: string; host: string; name: string; value: string; purpose: string; optional?: boolean };

export function dnsRecords(d: { hostname: string; verifyToken: string }): DnsRecord[] {
  const zone = registrable(d.hostname);
  const rec = (type: string, name: string, value: string, purpose: string, optional?: boolean): DnsRecord =>
    ({ type, host: hostField(name, zone), name, value, purpose, ...(optional ? { optional } : {}) });
  const out = [rec("TXT", TXT_NAME(d.hostname), TXT_VALUE(d.verifyToken), "Proves you own this domain")];
  if (isApex(d.hostname)) {
    out.push(rec("A", d.hostname, APEX_A_RECORD(), "Points your domain to your store"));
    out.push(rec("CNAME", `www.${d.hostname}`, CNAME_TARGET(), "Makes www." + d.hostname + " open your store too", true));
  } else {
    out.push(rec("CNAME", d.hostname, CNAME_TARGET(), "Points your domain to your store"));
    const bare = sibling(d.hostname);
    if (bare) {
      // the bare domain opens the store too: A records to the edge (delete any other A / AAAA records on @)
      for (const ip of APEX_EDGE_IPS()) out.push(rec("A", bare, ip, `Makes ${bare} (without www) open your store too. Delete any other A or AAAA record on @ and any domain forwarding`, true));
    }
  }
  return out;
}

export async function listDomains(orgId: string) {
  const s = await storeForOrg(orgId);
  if (!s) return [];
  const db = await getDb();
  const mine = () => db.select().from(schema.storeDomains).where(and(eq(schema.storeDomains.storeId, s.id), eq(schema.storeDomains.orgId, orgId))).orderBy(asc(schema.storeDomains.createdAt));
  const rows = await mine();
  // Bare domains added before the www setup (no shared A record exists): move them to www.<domain>, which every
  // provider can point with a CNAME, so the merchant sees records they can actually add.
  if (APEX_A_RECORD()) return rows;
  let moved = false;
  for (const d of rows) {
    if (!isApex(d.hostname) || (d.status === "verified" && d.sslStatus === "active")) continue;
    const www = `www.${d.hostname}`;
    const [taken] = await db.select({ id: schema.storeDomains.id }).from(schema.storeDomains).where(eq(schema.storeDomains.hostname, www));
    if (taken) continue;
    await removeEdgeHostname(d.hostname).catch(() => undefined);
    await db.update(schema.storeDomains).set({
      hostname: www, status: "pending_dns", sslStatus: "pending_setup", verifiedAt: null,
      lastCheckMessage: `Set up as ${www}: add the TXT and CNAME records below, and forward ${d.hostname} to https://${www}.`,
    }).where(eq(schema.storeDomains.id, d.id));
    moved = true;
  }
  return moved ? mine() : rows;
}

export async function addDomain(orgId: string, raw: string): Promise<{ ok: true; id: string; hostname: string; note?: string } | { ok: false; message: string }> {
  const s = await storeForOrg(orgId);
  if (!s) return { ok: false, message: "Create your store first" };
  let host = normaliseHost(raw);
  if (!HOST_RE.test(host)) return { ok: false, message: "Enter a domain like mybrand.com or shop.mybrand.com" };
  if (PLATFORM.some((p) => host === p || host.endsWith(`.${p}`))) return { ok: false, message: "Use your own domain here. Your free store link already works." };
  let note: string | undefined;
  // A bare domain needs an A record; when the edge has no fixed IP, connect www.<domain> (a CNAME works everywhere)
  if (isApex(host) && !APEX_A_RECORD()) {
    note = `We connected www.${host} — the bare domain cannot point to a store directly at most providers. Set ${host} to forward to https://www.${host} (steps below).`;
    host = `www.${host}`;
  }
  const db = await getDb();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.storeDomains).where(eq(schema.storeDomains.storeId, s.id));
  if (n >= MAX_DOMAINS) return { ok: false, message: `You can connect up to ${MAX_DOMAINS} domains` };
  const twin = sibling(host);
  const [taken] = await db.select({ id: schema.storeDomains.id, storeId: schema.storeDomains.storeId }).from(schema.storeDomains)
    .where(twin ? or(eq(schema.storeDomains.hostname, host), eq(schema.storeDomains.hostname, twin)) : eq(schema.storeDomains.hostname, host));
  if (taken) return { ok: false, message: taken.storeId === s.id ? "This domain is already added below" : "This domain is already connected to another store" };
  const id = newId("sd");
  try {
    await db.insert(schema.storeDomains).values({ id, storeId: s.id, orgId, hostname: host, verifyToken: randomToken(18).replace(/[^A-Za-z0-9]/g, "x"), isPrimary: n === 0 });
  } catch { return { ok: false, message: "This domain is already connected to a store" }; }
  return { ok: true, id, hostname: host, ...(note ? { note } : {}) };
}

export type Resolve = { txt: (n: string) => Promise<string[][]>; cname: (n: string) => Promise<string[]>; a: (n: string) => Promise<string[]> };

/** Public resolvers first: the server's own resolver can cache an old "not found" for hours after the merchant fixes DNS. */
function makeResolver(servers?: string[]): Resolve {
  const r = new Resolver({ timeout: 4000, tries: 2 });
  if (servers) r.setServers(servers);
  return { txt: (n) => r.resolveTxt(n), cname: (n) => r.resolveCname(n), a: (n) => r.resolve4(n) };
}
const PUBLIC = () => makeResolver(["1.1.1.1", "8.8.8.8", "1.0.0.1", "8.8.4.4"]);
const SYSTEM = () => makeResolver();
const quiet = async <T,>(p: Promise<T>, fallback: T) => { try { return await p; } catch { return fallback; } };
const clean = (x: string) => x.toLowerCase().replace(/\.$/, "");

/** Pure check, exported for tests. Says exactly what was found, so the merchant knows which record to fix. */
export async function checkDns(d: { hostname: string; verifyToken: string }, dns?: Resolve) {
  const resolvers = dns ? [dns] : [PUBLIC(), SYSTEM()];
  const want = TXT_VALUE(d.verifyToken);
  const target = CNAME_TARGET();
  const fixedA = APEX_A_RECORD();
  let owned = false, pointed = false, cnames: string[] = [], aRecs: string[] = [], targetA: string[] = [];
  for (const r of resolvers) {
    const txt = [
      ...(await quiet(r.txt(TXT_NAME(d.hostname)), [] as string[][])),
      ...(await quiet(r.txt(d.hostname), [] as string[][])),
    ].map((x) => x.join("").trim().replace(/^"|"$/g, ""));
    owned ||= txt.includes(want);
    cnames = (await quiet(r.cname(d.hostname), [] as string[])).map(clean);
    aRecs = await quiet(r.a(d.hostname), [] as string[]);
    if (!targetA.length) targetA = await quiet(r.a(target), [] as string[]);
    pointed ||= cnames.includes(target)
      || (!!fixedA && aRecs.includes(fixedA))
      // Cloudflare-proxied CNAME, CNAME flattening or ALIAS records show up as the edge's own IPs
      || (aRecs.length > 0 && targetA.length > 0 && aRecs.every((ip) => targetA.includes(ip)));
    if (owned && pointed) break;
  }
  const apex = isApex(d.hostname);
  const routeHint = apex
    ? fixedA ? `add an A record: Host @ → ${fixedA}` : `connect www.${d.hostname} instead`
    : `add a CNAME record: Host ${hostField(d.hostname, registrable(d.hostname))} → ${target}`;
  let message: string;
  if (!owned) {
    message = `TXT record not found yet. Add it with Host ${hostField(TXT_NAME(d.hostname), registrable(d.hostname))} and the value shown below. New records usually work in 5–30 minutes (rarely up to 24 hours).`;
  } else if (!pointed) {
    const seen = cnames.length ? `It points to ${cnames.join(", ")} now` : aRecs.length ? `It points to ${aRecs.join(", ")} now (an old A record — delete it)` : "No pointing record found yet";
    message = `Ownership verified. ${seen}: ${routeHint}.`;
  } else {
    message = "Domain verified and pointing to your store.";
  }
  return { owned, pointed, message, found: { cname: cnames, a: aRecs }, edgeIps: targetA };
}

type DomainRow = typeof schema.storeDomains.$inferSelect;

/**
 * www.<domain>: when the bare domain's A records point at the edge, put it on the edge too (certificate) so brand.com
 * opens the store. Returns its SSL state, "not_pointed", or null (not a www host / edge not set up).
 */
async function syncBareDomain(host: string, dns?: Resolve, knownEdgeIps: string[] = []) {
  const twin = sibling(host);
  if (!twin || isApex(host)) return null;
  const bareA = await quiet((dns ?? PUBLIC()).a(twin), [] as string[]);
  const edgeIps = new Set([...APEX_EDGE_IPS(), ...knownEdgeIps]);
  if (!bareA.length || !bareA.every((ip) => edgeIps.has(ip))) return "not_pointed" as const;
  const e = await ensureEdgeHostname(twin);
  // Cloudflare wants a one-time TXT before it serves a bare domain that points with A records
  if (e?.ownership) return { ownership: e.ownership } as const;
  return e?.ssl ?? null;
}

/** Check one domain and save the result (DNS, then SSL on the edge). */
async function runCheck(d: DomainRow, dns?: Resolve) {
  const db = await getDb();
  const r = await checkDns(d, dns);
  let sslStatus = d.sslStatus;
  let message = r.message;
  if (r.owned && r.pointed) {
    const edge = await ensureEdgeHostname(d.hostname);
    if (edge) {
      sslStatus = edge.ssl;
      // the A-record setup also serves www.<domain>; give it a certificate too (its own CNAME is optional)
      const twin = sibling(d.hostname);
      if (twin && isApex(d.hostname)) await ensureEdgeHostname(twin);
      message = edge.ssl === "active" ? `Your store is live at https://${d.hostname}` : edge.ssl === "failed" ? `SSL failed: ${edge.detail} Check the records, then press Check again.` : `DNS is correct. ${edge.detail}`;
      const bare = await syncBareDomain(d.hostname, dns, r.edgeIps);
      const bareHost = sibling(d.hostname);
      if (bare && typeof bare === "object") {
        message += `. One more record for ${bareHost} (without www): TXT, Host ${hostField(bare.ownership.name, registrable(d.hostname))}, Value ${bare.ownership.value}. Add it, then press Check DNS.`;
      } else if (edge.ssl === "active" && bare) {
        message += bare === "active" ? ` and https://${bareHost}` : bare === "pending" ? ` (https://${bareHost} is being set up)` : `. To open it without www too, add the A records for ${bareHost} shown below.`;
      }
    } else if (sslStatus !== "active") {
      sslStatus = process.env.STORE_SSL_EDGE === "on" ? "pending" : "pending_setup";
      message = "DNS is correct. Vishwaship is switching on HTTPS for your domain; it goes live once that is done.";
    }
  } else if (sslStatus === "active" || sslStatus === "pending") {
    // records were removed or never pointed here: never show (or redirect buyers to) a domain that does not reach the store
    sslStatus = "pending_setup";
  }
  await db.update(schema.storeDomains).set({
    status: r.owned ? "verified" : d.status === "verified" ? "failed" : "pending_dns",
    verifiedAt: r.owned ? d.verifiedAt ?? new Date() : d.verifiedAt,
    sslStatus,
    lastCheckedAt: new Date(), lastCheckMessage: message,
  }).where(eq(schema.storeDomains.id, d.id));
  return { ...r, message, sslStatus, live: r.owned && sslStatus === "active" };
}

export async function verifyDomain(orgId: string, id: string, dns?: Resolve) {
  const db = await getDb();
  const [d] = await db.select().from(schema.storeDomains).where(and(eq(schema.storeDomains.id, id), eq(schema.storeDomains.orgId, orgId)));
  if (!d) return { ok: false as const, message: "Domain not found" };
  return { ok: true as const, ...(await runCheck(d, dns)) };
}

/**
 * Background: every 10 minutes re-check domains that are not live yet (added in the last 30 days), so a merchant who
 * added the records and closed the page still goes live; tell them in the portal when it happens.
 */
export async function sweepPendingDomains(dns?: Resolve, limit = 40) {
  const db = await getDb();
  const since = new Date(Date.now() - 30 * 86_400_000);
  const rows = await db.select().from(schema.storeDomains)
    // not live yet (added in the last 30 days), or live but not checked for 6 hours: picks up a bare domain the merchant
    // pointed later, and notices records that were removed
    .where(or(
      and(gt(schema.storeDomains.createdAt, since), or(ne(schema.storeDomains.status, "verified"), ne(schema.storeDomains.sslStatus, "active"))),
      and(eq(schema.storeDomains.status, "verified"), eq(schema.storeDomains.sslStatus, "active"), or(isNull(schema.storeDomains.lastCheckedAt), lt(schema.storeDomains.lastCheckedAt, new Date(Date.now() - 6 * 3_600_000)))),
    ))
    .orderBy(asc(schema.storeDomains.lastCheckedAt)).limit(limit);
  let live = 0;
  for (const d of rows) {
    try {
      if (d.status === "verified" && d.sslStatus === "active") {
        // already live: only add the bare domain if it was pointed since; never downgrade a live store on a DNS hiccup
        const bare = await syncBareDomain(d.hostname, dns);
        const extra = bare && typeof bare === "object"
          ? { lastCheckMessage: `Your store is live at https://${d.hostname}. One more record for ${sibling(d.hostname)} (without www): TXT, Host ${hostField(bare.ownership.name, registrable(d.hostname))}, Value ${bare.ownership.value}. Add it, then press Check DNS.` }
          : {};
        await db.update(schema.storeDomains).set({ lastCheckedAt: new Date(), ...extra }).where(eq(schema.storeDomains.id, d.id));
        continue;
      }
      const r = await runCheck(d, dns);
      if (r.live && d.sslStatus !== "active") {
        live++;
        await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: d.orgId, kind: "store", title: `Your store is live on ${d.hostname}`.slice(0, 200), href: "/portal/store/domains/" });
      }
    } catch (e) { console.error("[store domains] check", d.hostname, (e as Error).message); }
  }
  return { checked: rows.length, live };
}

export async function setPrimary(orgId: string, id: string) {
  const db = await getDb();
  const [d] = await db.select().from(schema.storeDomains).where(and(eq(schema.storeDomains.id, id), eq(schema.storeDomains.orgId, orgId)));
  if (!d) return { ok: false as const, message: "Domain not found" };
  if (d.status !== "verified") return { ok: false as const, message: "Verify the domain before making it primary" };
  await db.update(schema.storeDomains).set({ isPrimary: false }).where(and(eq(schema.storeDomains.storeId, d.storeId), ne(schema.storeDomains.id, d.id)));
  await db.update(schema.storeDomains).set({ isPrimary: true }).where(eq(schema.storeDomains.id, d.id));
  return { ok: true as const };
}

export async function disconnectDomain(orgId: string, id: string) {
  const db = await getDb();
  const res = await db.delete(schema.storeDomains).where(and(eq(schema.storeDomains.id, id), eq(schema.storeDomains.orgId, orgId))).returning({ host: schema.storeDomains.hostname });
  if (!res.length) return { ok: false as const, message: "Domain not found" };
  const host = res[0].host;
  try {
    await removeEdgeHostname(host);
    const twin = sibling(host);
    if (twin && isApex(host)) await removeEdgeHostname(twin);
  } catch (e) { console.error("[store domains] edge remove", host, (e as Error).message); }
  return { ok: true as const, host };
}

/** Storefront routing: a verified custom domain → store. www.<domain> and <domain> reach the same store. */
export async function storeByHost(host: string) {
  const h = normaliseHost(host);
  const twin = sibling(h);
  const db = await getDb();
  const rows = await db.select({ storeId: schema.storeDomains.storeId, hostname: schema.storeDomains.hostname }).from(schema.storeDomains)
    .where(and(twin ? or(eq(schema.storeDomains.hostname, h), eq(schema.storeDomains.hostname, twin)) : eq(schema.storeDomains.hostname, h), eq(schema.storeDomains.status, "verified")));
  return (rows.find((r) => r.hostname === h) ?? rows[0])?.storeId ?? null;
}

/** https://<primary domain> of a store once it is live (verified + SSL active), else null (use the hosted link). */
export async function liveOrigin(slug: string): Promise<string | null> {
  const db = await getDb();
  const [d] = await db.select({ host: schema.storeDomains.hostname }).from(schema.storeDomains)
    .innerJoin(schema.stores, eq(schema.stores.id, schema.storeDomains.storeId))
    .where(and(eq(schema.stores.slug, slug), eq(schema.storeDomains.isPrimary, true), eq(schema.storeDomains.status, "verified"), eq(schema.storeDomains.sslStatus, "active")));
  return d ? `https://${d.host}` : null;
}
