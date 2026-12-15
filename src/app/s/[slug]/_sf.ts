import "server-only";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { sized } from "@/lib/store-img";
import { liveOrigin, storeByHost } from "@/server/store/domains";
import { type Storefront, faviconUrl, loadStorefront } from "@/server/store/public";

export type SfParams = Promise<{ slug: string }>;
export type SfSearch = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Query string that keeps preview / demo-theme mode on internal links ("" for a normal buyer visit). */
export const keepQs = (sf: Storefront) => (sf.demo ? `theme=${sf.themeKey}` : sf.preview ? "preview=1" : "");

/** "~d" is the internal slug custom-domain requests are rewritten to (next.config.ts); the store comes from the Host. */
export async function resolveSf(params: SfParams, searchParams?: SfSearch, opts: { allowUnavailable?: boolean } = {}): Promise<Storefront> {
  const sf = await resolveAny(params, searchParams);
  // trial / plan over: every buyer page (custom domain or hosted link) shows the neutral "unavailable" page instead
  if (sf.unavailable && !opts.allowUnavailable) redirect(`${sf.base}/unavailable/`);
  return sf;
}

/**
 * The merchant's domain for a "~d" request: from the SSL edge's x-vs-store-host when it carries our secret edge key
 * (the edge reaches us on our own host), else the Host header (domain pointed straight at this app).
 */
export function merchantHost(h: Headers): string {
  // the runtime key or the one this build's rewrites were made with (a host may keep a stale runtime value)
  const sent = (h.get("x-vs-edge-key") ?? "").trim();
  const keys = [process.env.STORE_EDGE_KEY, process.env.VS_EDGE_KEY_BUILD].map((k) => (k ?? "").trim()).filter((k) => k.length >= 24);
  const viaEdge = sent && keys.includes(sent) ? h.get("x-vs-store-host") : null;
  return (viaEdge ?? h.get("host") ?? "").trim().toLowerCase().replace(/:\d+$/, "");
}

async function resolveAny(params: SfParams, searchParams?: SfSearch): Promise<Storefront> {
  const { slug } = await params;
  const sp = searchParams ? await searchParams : {};
  const internal = (() => { try { return decodeURIComponent(slug); } catch { return slug; } })();
  // "_domain" (cannot be a store slug: slugs start with a letter or digit); "~d" kept for older builds
  if (internal === "_domain" || internal === "~d") {
    const h = await headers();
    const host = merchantHost(h);
    const id = host ? await storeByHost(host) : null;
    if (!id) {
      // no secrets: only lengths / whether the key matched, so the host logs show why a merchant domain got 404
      const sent = (h.get("x-vs-edge-key") ?? "").trim();
      console.warn("[store domain 404]", JSON.stringify({ slug, host, storeHost: h.get("x-vs-store-host"), sentLen: sent.length,
        runtimeLen: (process.env.STORE_EDGE_KEY ?? "").trim().length, buildLen: (process.env.VS_EDGE_KEY_BUILD ?? "").trim().length,
        runtimeMatch: sent === (process.env.STORE_EDGE_KEY ?? "").trim(), buildMatch: sent === (process.env.VS_EDGE_KEY_BUILD ?? "").trim() }));
      notFound();
    }
    const db = await getDb();
    const [s] = await db.select({ slug: schema.stores.slug }).from(schema.stores).where(eq(schema.stores.id, id));
    const sf = s ? await loadStorefront(s.slug) : null;
    if (!sf) notFound();
    return { ...sf, base: "" };
  }
  const sf = await loadStorefront(slug, { preview: one(sp.preview) === "1", demoTheme: one(sp.theme) || undefined });
  if (!sf) notFound();
  // buyers on the hosted link go to the merchant's own domain once it is live (the owner's preview / demo stay here)
  if (!sf.preview && !sf.demo) return { ...sf, liveOrigin: await liveOrigin(sf.slug).catch(() => null) };
  return sf;
}

export const appUrl = () => (process.env.APP_URL ?? (process.env.NODE_ENV === "production" ? "https://vishwaship.in" : "http://localhost:3000")).replace(/\/$/, "");

/** Canonical origin+base: the primary verified custom domain (once SSL is active) or the hosted link. */
export async function canonicalBase(sf: Storefront) {
  if (sf.demo) return `${appUrl()}/s/demo`;
  const db = await getDb();
  const [d] = await db.select({ host: schema.storeDomains.hostname }).from(schema.storeDomains)
    .where(and(eq(schema.storeDomains.storeId, sf.id), eq(schema.storeDomains.isPrimary, true), eq(schema.storeDomains.status, "verified"), eq(schema.storeDomains.sslStatus, "active")));
  return d ? `https://${d.host}` : `${appUrl()}/s/${sf.slug}`;
}

export async function sfMeta(sf: Storefront, path: string, title?: string, description?: string): Promise<Metadata> {
  const base = await canonicalBase(sf);
  const t = title ? `${title} | ${sf.name}` : sf.settings.seo.title || sf.name;
  const fav = faviconUrl(sf);
  const icon = fav ? sized(fav, 256) : null;
  return {
    // the store's own tab icon (favicon, else logo) instead of the Vishwaship one from the root layout
    ...(icon ? { icons: { icon: [{ url: icon }], shortcut: icon, apple: icon } } : {}),
    title: t,
    description: description || sf.settings.seo.description || sf.settings.tagline || undefined,
    alternates: { canonical: `${base}${path}` },
    robots: sf.indexable ? { index: true, follow: true } : { index: false, follow: false },
    openGraph: { title: t, siteName: sf.name, type: "website", url: `${base}${path}` },
  };
}
