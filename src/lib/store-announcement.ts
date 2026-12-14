import { z } from "zod";

/**
 * Store announcement bar (Theme Editor → Announcement bar). Lives in the theme config, so it follows the same
 * draft → preview → publish flow as the rest of the design: buyers see changes only after Publish.
 * Scheduling is checked when the page is shown (store time zone), so announcements switch on and off by themselves.
 */

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1a2b3c");
/** Links: a page of this store ("/shop/") or a full https link. Never javascript: or other schemes. */
export const safeLink = z.string().trim().max(300).refine((v) => v === "" || /^\/(?![\/\\])[^\s"'<>\\]*$/.test(v) || /^https:\/\/[^\s"'<>]+$/i.test(v), "Use a store page like /shop/ or a full https:// link").default("");

export const ANN_PAGES = { all: "All pages", home: "Home page", product: "Product pages", collection: "Shop / collection pages", cart: "Cart page", other: "Other pages (about, contact, policies)" } as const;
export type AnnPage = Exclude<keyof typeof ANN_PAGES, "all">;
export const ANN_MODES = { static: "Static (one at a time, no animation)", rotate: "Rotate (fade)", slide: "Slide", marquee: "Scrolling text" } as const;
export const ANN_ICONS = ["", "🚚", "🎉", "🔥", "🎁", "⭐", "💎", "🏷️", "⚡", "📦", "🛍️", "✨", "🪔", "💳", "📣"] as const;

export const Announcement = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
  text: z.string().trim().min(1, "Write the announcement").max(160),
  icon: z.string().max(8).default(""),
  enabled: z.boolean().default(true),
  ctaText: z.string().trim().max(30).default(""),
  ctaHref: safeLink,
  /** Coupon code shown with a "copy" button. */
  code: z.string().trim().max(30).regex(/^[A-Za-z0-9_-]*$/, "Code: letters and numbers only").default(""),
  /** ISO local date-time in the store time zone ("2026-12-20T09:00"); empty = no limit. */
  startsAt: z.string().regex(/^$|^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).default(""),
  endsAt: z.string().regex(/^$|^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).default(""),
  priority: z.number().int().min(0).max(100).default(0),
  pages: z.array(z.enum(["all", "home", "product", "collection", "cart", "other"])).min(1).default(["all"]),
  devices: z.enum(["all", "desktop", "mobile"]).default("all"),
});
export type Announcement = z.infer<typeof Announcement>;

export const AnnouncementBar = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(["static", "rotate", "slide", "marquee"]).default("rotate"),
  /** Seconds each announcement stays (rotate / slide); marquee speed in pixels per second. */
  interval: z.number().min(2).max(30).default(5),
  speed: z.number().min(20).max(200).default(60),
  transitionMs: z.number().int().min(100).max(2000).default(500),
  pauseOnHover: z.boolean().default(true),
  sticky: z.boolean().default(false),
  closable: z.boolean().default(false),
  timezone: z.string().max(40).default("Asia/Kolkata"),
  style: z.object({
    bg: hex.default("#1b2a4a"), color: hex.default("#ffffff"),
    font: z.enum(["theme", "heading", "system"]).default("theme"),
    size: z.number().int().min(11).max(20).default(13), weight: z.enum(["400", "500", "600", "700"]).default("500"),
    align: z.enum(["left", "center", "right"]).default("center"),
    height: z.number().int().min(28).max(64).default(38), padX: z.number().int().min(0).max(40).default(16),
    border: z.enum(["none", "bottom", "top", "both"]).default("none"), borderColor: hex.default("#000000"),
    ctaBg: hex.default("#f97316"), ctaColor: hex.default("#ffffff"),
  }).default({}),
  items: z.array(Announcement).max(30).default([]),
});
export type AnnouncementBar = z.infer<typeof AnnouncementBar>;

export const DEFAULT_BAR: AnnouncementBar = AnnouncementBar.parse({});

/** Current local "YYYY-MM-DDTHH:mm" in a time zone. */
export function localNow(tz: string, now = new Date()) {
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  } catch { return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16); }
}

/** Is this announcement on right now (schedule only)? */
export function liveNow(a: Announcement, tz: string, now = new Date()) {
  if (!a.enabled) return false;
  const t = localNow(tz, now);
  if (a.startsAt && t < a.startsAt) return false;
  if (a.endsAt && t >= a.endsAt) return false;
  return true;
}
export function scheduleState(a: Announcement, tz: string, now = new Date()): "live" | "scheduled" | "ended" | "off" {
  if (!a.enabled) return "off";
  const t = localNow(tz, now);
  if (a.startsAt && t < a.startsAt) return "scheduled";
  if (a.endsAt && t >= a.endsAt) return "ended";
  return "live";
}

/** Announcements to show on one page now: enabled, in schedule, for this page, highest priority first, then their order. */
export function activeAnnouncements(bar: AnnouncementBar | undefined, page: AnnPage, now = new Date(), limit = 10) {
  if (!bar?.enabled) return [];
  return bar.items
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => liveNow(a, bar.timezone, now) && (a.pages.includes("all") || a.pages.includes(page)))
    .sort((x, y) => y.a.priority - x.a.priority || x.i - y.i)
    .slice(0, limit)
    .map(({ a }) => a);
}
