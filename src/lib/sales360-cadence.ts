/**
 * Sales360 lead assignment rules + contact plan (owner 2026-12-14). No database here, so it is unit-tested directly.
 *
 * Contact plan: every assigned lead gets 5 WhatsApp messages and 5 calls, in this order: Message 1 → Call 1 →
 * Message 2 → Call 2 … Message 5 → Call 5. Each step is due N hours after the lead was first assigned. Messages are
 * admin-editable (formal English + emojis, like every customer WhatsApp text) and are sent by the salesman from his
 * WhatsApp with one tap; the steps done are counted on the lead (Msg 3/5, Call 2/5).
 *
 * Assignment rules: OFF by default (manual — a manager assigns every new lead). When ON, round robin / smart pick a
 * salesman from the chosen people, each with a share (weight) and an optional daily cap; a route can send leads of
 * one business type, source or shipping type to particular people.
 */

export const CADENCE_KEY = "sales360_cadence";
export const CADENCE_STEPS = 5;
/** The contact plan runs while the lead is in these steps; Interested and later are worked by hand. */
export const CADENCE_STAGES = ["new", "potential", "follow_up"] as const;
export const inCadence = (stage: string) => (CADENCE_STAGES as readonly string[]).includes(stage);

export type CadenceMsg = { text: string; afterHours: number };
export type CadenceCall = { afterHours: number };
export type CadenceSettings = { messages: CadenceMsg[]; calls: CadenceCall[] };

/** {name} = the lead's first name, {me} = the salesman's first name. */
export const DEFAULT_CADENCE: CadenceSettings = {
  messages: [
    { afterHours: 0, text: "Hello {name} 👋\n\nThank you for your interest in Vishwaship! I am {me} from the Vishwaship sales team. 🚚\n\nWe help businesses ship all over India with top courier partners, low rates, COD and doorstep pickup — all from one panel.\n\nMay I call you for 2 minutes to understand your shipping needs? 📞" },
    { afterHours: 24, text: "Hello {name} 😊\n\nFollowing up on your enquiry with Vishwaship. Could you please share how many orders you ship in a month and the usual parcel weight? 📦\n\nI will send you the best rates for your business." },
    { afterHours: 72, text: "Hello {name} 🙏\n\nA quick reminder of what you get with Vishwaship:\n✅ Many top courier partners in one panel\n✅ COD remittance twice a week\n✅ Doorstep pickup and NDR support\n\nShall I help you create your account today?" },
    { afterHours: 120, text: "Hello {name} 👋\n\nCreating your Vishwaship account takes only a few minutes, and our team will help you with your first shipment. 💼\n\nPlease reply here if you have any questions — I am happy to help." },
    { afterHours: 168, text: "Hello {name} 🙂\n\nThis is my last follow-up for now. Whenever you are ready to ship, just reply to this message and I will set everything up for you. 🚀\n\nThank you,\n{me}\nVishwaship" },
  ],
  calls: [{ afterHours: 0 }, { afterHours: 24 }, { afterHours: 72 }, { afterHours: 120 }, { afterHours: 168 }],
};

const hours = (v: unknown, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(24 * 30, n)) : d; };
export function cleanCadence(v: unknown): CadenceSettings {
  const o = (v ?? {}) as Partial<CadenceSettings>;
  const msgs = Array.isArray(o.messages) ? o.messages : [];
  const calls = Array.isArray(o.calls) ? o.calls : [];
  return {
    messages: DEFAULT_CADENCE.messages.map((d, i) => ({ text: String(msgs[i]?.text ?? "").trim().slice(0, 1000) || d.text, afterHours: hours(msgs[i]?.afterHours, d.afterHours) })),
    calls: DEFAULT_CADENCE.calls.map((d, i) => ({ afterHours: hours(calls[i]?.afterHours, d.afterHours) })),
  };
}

export const fillMessage = (t: string, name: string, me: string) => t.replace(/\{name\}/g, name.trim().split(/\s+/)[0] || "").replace(/\{me\}/g, me.trim().split(/\s+/)[0] || "Vishwaship team");

export type CadenceStep = { kind: "msg" | "call"; n: number; dueAt: Date };
/** "msg:2" / "call:3" (stored on the lead) and back. "done" = all 10 steps done. */
export const stepKey = (s: CadenceStep | null) => (s ? `${s.kind}:${s.n}` : "done");
export function parseStep(k: string | null | undefined): { kind: "msg" | "call"; n: number } | null {
  const m = /^(msg|call):([1-5])$/.exec(k ?? "");
  return m ? { kind: m[1] as "msg" | "call", n: Number(m[2]) } : null;
}
export const stepLabel = (k: string | null | undefined) => { const s = parseStep(k); return s ? `${s.kind === "msg" ? "Message" : "Call"} ${s.n}` : ""; };

/**
 * The next step: the message goes first, then the call of the same number (Msg 1 → Call 1 → Msg 2 …). A call made
 * before its message does not hold the plan up: the missing message is simply next.
 */
export function nextCadenceStep(c: CadenceSettings, done: { msgs: number; calls: number }, start: Date): CadenceStep | null {
  const m = Math.max(0, Math.min(CADENCE_STEPS, done.msgs)), k = Math.max(0, Math.min(CADENCE_STEPS, done.calls));
  if (m >= CADENCE_STEPS && k >= CADENCE_STEPS) return null;
  const kind: "msg" | "call" = m >= CADENCE_STEPS ? "call" : k >= CADENCE_STEPS ? "msg" : m <= k ? "msg" : "call";
  const n = (kind === "msg" ? m : k) + 1;
  const h = kind === "msg" ? c.messages[n - 1].afterHours : c.calls[n - 1].afterHours;
  return { kind, n, dueAt: new Date(start.getTime() + h * 3600_000) };
}

/** The whole plan for the lead page: 10 rows in order, each done / due (overdue) / later. */
export function cadencePlan(c: CadenceSettings, done: { msgs: number; calls: number }, start: Date, now = new Date()) {
  const rows: Array<{ kind: "msg" | "call"; n: number; dueAt: Date; done: boolean; due: boolean }> = [];
  for (let i = 1; i <= CADENCE_STEPS; i++) {
    for (const kind of ["msg", "call"] as const) {
      const dueAt = new Date(start.getTime() + (kind === "msg" ? c.messages[i - 1].afterHours : c.calls[i - 1].afterHours) * 3600_000);
      const d = kind === "msg" ? done.msgs >= i : done.calls >= i;
      rows.push({ kind, n: i, dueAt, done: d, due: !d && dueAt <= now });
    }
  }
  return rows;
}

// ---------------- assignment rules ----------------
export const ROUTE_FIELDS = [{ key: "business", label: "Business type" }, { key: "source", label: "Lead source" }, { key: "ship", label: "Shipping type" }] as const;
export type RouteField = (typeof ROUTE_FIELDS)[number]["key"];
export type AssignPerson = { userId: string; share: number; dailyCap: number | null };
export type AssignRoute = { field: RouteField; value: string; to: string[] };
export type AssignRules = { people: AssignPerson[]; routes: AssignRoute[] };
export const EMPTY_RULES: AssignRules = { people: [], routes: [] };

export function cleanRules(v: unknown): AssignRules {
  const o = (v ?? {}) as Partial<AssignRules>;
  const seen = new Set<string>();
  const people: AssignPerson[] = [];
  for (const p of Array.isArray(o.people) ? o.people.slice(0, 100) : []) {
    const userId = String(p?.userId ?? "").slice(0, 40);
    if (!userId || seen.has(userId)) continue;
    seen.add(userId);
    const cap = p?.dailyCap == null || (p.dailyCap as unknown) === "" ? null : Math.round(Number(p.dailyCap));
    people.push({ userId, share: Math.max(1, Math.min(10, Math.round(Number(p?.share) || 1))), dailyCap: cap != null && Number.isFinite(cap) && cap > 0 ? Math.min(cap, 1000) : null });
  }
  const routes: AssignRoute[] = [];
  for (const r of Array.isArray(o.routes) ? o.routes.slice(0, 20) : []) {
    const field = ROUTE_FIELDS.some((f) => f.key === r?.field) ? (r.field as RouteField) : null;
    const value = String(r?.value ?? "").trim().slice(0, 40);
    const to = [...new Set((Array.isArray(r?.to) ? r.to : []).map((x) => String(x).slice(0, 40)).filter(Boolean))].slice(0, 50);
    if (field && value && to.length) routes.push({ field, value, to });
  }
  return { people, routes };
}

export type RouteLead = { businessType?: string | null; source?: string | null; segment?: string | null };
/** The first route this lead matches (null = the general pool). */
export function matchRoute(rules: AssignRules, l: RouteLead): AssignRoute | null {
  const val = (f: RouteField) => (f === "business" ? l.businessType : f === "source" ? l.source : l.segment) ?? "";
  return rules.routes.find((r) => val(r.field) === r.value) ?? null;
}

export type Candidate = { id: string; share: number; dailyCap: number | null; today: number; open: number; lastAt: number };
/**
 * Who gets the lead. People at their daily cap are skipped. Round robin: fewest leads today for their share
 * (share 2 = twice as many), then whoever got one longest ago. Smart: fewest open leads for their share first.
 */
export function chooseOwner(c: Candidate[], mode: "round_robin" | "smart"): string | null {
  const ok = c.filter((x) => x.dailyCap == null || x.today < x.dailyCap);
  if (!ok.length) return null;
  const load = (x: Candidate) => (mode === "smart" ? x.open : x.today) / Math.max(1, x.share);
  return [...ok].sort((a, b) => load(a) - load(b) || a.lastAt - b.lastAt || a.id.localeCompare(b.id))[0].id;
}
