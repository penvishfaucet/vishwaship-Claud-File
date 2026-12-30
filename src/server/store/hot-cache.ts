/**
 * Short-lived copies in the server's memory (owner 2026-12-31: many stores must not slow the site down).
 * - Many visitors asking for the same thing at once share ONE load (no pile-up on the database).
 * - A copy is used for `ttlMs`; right after the merchant worked on the store it is only used for BUSY_MS, so edits show at once.
 * - If the database does not answer, the last good copy is shown for up to `staleMs` instead of an error page.
 * - The total weight is capped; the copies used longest ago go first.
 * State hangs on globalThis: Next.js bundles pages and API routes separately, and both must see the same copies.
 */
type Entry = { value: unknown; at: number; weight: number };
type State = { entries: Map<string, Entry>; loading: Map<string, Promise<unknown>>; weight: number };
const g = globalThis as unknown as { __vsHot?: Map<string, State>; __vsStoreTouched?: Map<string, number> };

const BUSY_MS = 1_500, TOUCH_MS = 30_000;
const touched = (g.__vsStoreTouched ??= new Map());

/** The merchant (or staff for them) used the store's portal: for the next half minute buyers get practically fresh pages. */
export function touchStore(orgId: string, now = Date.now()) {
  touched.set(orgId, now);
  if (touched.size > 2_000) for (const [k, at] of touched) if (now - at > TOUCH_MS) touched.delete(k);
}
const isTouched = (orgId: string, now: number) => now - (touched.get(orgId) ?? -Infinity) < TOUCH_MS;

export type HotOptions<T> = {
  ttlMs: number; maxWeight: number; staleMs?: number;
  weigh?: (v: T) => number;
  /** The customer account a copy belongs to (see touchStore). */
  orgOf?: (v: T) => string | null;
  /** False = never keep this answer (for example "not found"). */
  keep?: (v: T) => boolean;
};

export function hotCache<T>(name: string, o: HotOptions<T>) {
  const all = (g.__vsHot ??= new Map());
  let made = all.get(name);
  if (!made) { made = { entries: new Map(), loading: new Map(), weight: 0 }; all.set(name, made); }
  const s = made;
  const drop = (key: string) => { const e = s.entries.get(key); if (e) { s.weight -= e.weight; s.entries.delete(key); } };

  return {
    async get(key: string, load: () => Promise<T>): Promise<T> {
      const now = Date.now(), e = s.entries.get(key);
      if (e) {
        const org = o.orgOf?.(e.value as T) ?? null;
        if (now - e.at < (org && isTouched(org, now) ? BUSY_MS : o.ttlMs)) {
          s.entries.delete(key); s.entries.set(key, e); // most recently used goes last
          return e.value as T;
        }
      }
      let p = s.loading.get(key) as Promise<T> | undefined;
      if (!p) {
        p = (async () => {
          const started = Date.now(); // the age counts from before the load: a change made during it is not hidden longer
          const v = await load();
          drop(key);
          const weight = o.weigh?.(v) ?? 1;
          if ((o.keep?.(v) ?? true) && weight <= o.maxWeight) {
            s.entries.set(key, { value: v, at: started, weight });
            s.weight += weight;
            for (const k of s.entries.keys()) { if (s.weight <= o.maxWeight) break; drop(k); }
          }
          return v;
        })().finally(() => s.loading.delete(key));
        s.loading.set(key, p);
      }
      try { return await p; } catch (err) {
        if (e && now - e.at < (o.staleMs ?? 0)) { console.error(`[hot cache ${name}] load failed, older copy shown:`, (err as Error).message); return e.value as T; }
        throw err;
      }
    },
    clear() { s.entries.clear(); s.weight = 0; },
    size: () => ({ entries: s.entries.size, weight: s.weight }),
  };
}
