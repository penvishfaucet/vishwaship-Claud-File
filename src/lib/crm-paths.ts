/**
 * The CRM app has no interface of its own (owner 2026-12-15: "interface wahi jo website ke Sales360 mein hai").
 * Every old /crm/… address (notifications, pushes, reports, installed apps) opens the matching Sales360 screen:
 * leads, lead, tasks and WhatsApp are the existing Sales360 pages; the newer screens are Sales360 tabs under /crm/.
 */
export const S360 = "/admin/sales360/";
export const S360_CRM = "/admin/sales360/crm/";

export function crmHref(href: string): string {
  if (!/^\/crm(\/|\?|#|$)/.test(href)) return href;
  const m = href.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/)!;
  const seg = m[1].replace(/^\/crm\/?/, "").split("/").filter(Boolean);
  const q = new URLSearchParams(m[2] ?? "");
  q.delete("source"); q.delete("appv");
  const qs = q.size ? `?${q}` : "", hash = m[3] ?? "";
  switch (seg[0]) {
    case undefined: case "more": return `${S360}${qs}${hash}`;
    case "lead": return seg[1] ? `${S360}lead/${seg[1]}/${qs}${hash}` : `${S360}leads/`;
    case "work": return `${S360}work/?cat=all`;
    case "whatsapp": case "chat": return seg[1] ? `/admin/chats/?lead=${encodeURIComponent(seg[1])}` : "/admin/chats/";
    // plain list / search = the Sales360 workspace; filtered lists need the filters only the bulk list has
    case "leads": return !q.size || (q.size === 1 && q.has("q")) ? `${S360}leads/${qs}` : `${S360_CRM}leads/${qs}`;
    case "bulk": return `${S360_CRM}leads/`;
    case "login": case "forgot": return href;
    default: return `${S360_CRM}${seg.map(encodeURIComponent).join("/")}/${qs}${hash}`;
  }
}

/** Where a sign-in may send the person: only our own CRM screens. */
export const safeCrmNext = (n: unknown): string => {
  const s = typeof n === "string" ? n : "";
  return /^\/(crm|admin\/sales360|admin\/chats)\/[^\\]*$/.test(s) && !s.startsWith("/crm/login") ? s : "/crm/";
};
