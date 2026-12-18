"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/server/auth/session";
import { ALLIN_SLABS, ALLIN_SPEEDS, type AllinConfig, type AllinSpeed } from "@/lib/allin";

const back = (q: string) => `/admin/pricing/?${q}#allin`;

/** Settings typed in the Flat All-in form (% and ₹ → bps and paise); blank = keep. */
function configFrom(fd: FormData): Partial<AllinConfig> {
  const num = (k: string) => { const raw = String(fd.get(k) ?? "").trim(); const n = Number(raw); return raw !== "" && Number.isFinite(n) && n >= 0 ? n : undefined; };
  const pct = (k: string) => { const n = num(k); return n === undefined ? undefined : Math.round(n * 100); };
  const rs = (k: string) => { const n = num(k); return n === undefined ? undefined : Math.round(n * 100); };
  const out: Partial<AllinConfig> = { marginBps: pct("marginPct"), minMarginBps: pct("minMarginPct"), rtoBps: pct("rtoPct"), codCapPaise: rs("codCapRs"), codExtraBps: pct("codExtraPct") };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as Partial<AllinConfig>;
}

/** Admin → Pricing → Flat All-in plan: work the card out from live costs, or save hand-typed prices and settings. */
export async function allinAction(fd: FormData) {
  const s = await requireStaff("pricing.write");
  const op = String(fd.get("op") ?? "");
  const m = await import("@/server/pricing/allin");
  let q = "";
  try {
    if (op === "recalc") {
      const card = await m.recalcAllinCard(configFrom(fd), s.userId);
      q = `allin=recalc-${Object.values(card.cells).reduce((t, c) => t + Object.keys(c).length, 0)}`;
    } else {
      const prices: Record<string, Partial<Record<AllinSpeed, number | null>>> = {};
      for (const g of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
        const raw = fd.get(`p-${g}-${sp}`);
        if (raw === null) continue;
        const t = String(raw).trim();
        (prices[String(g)] ??= {})[sp] = t === "" ? null : Number(t);
      }
      // per-courier prices: inputs "c|<courier key>|<slab>|<speed>"
      const courier: Record<string, Record<string, Partial<Record<AllinSpeed, number | null>>>> = {};
      for (const [name, raw] of fd.entries()) {
        const p = name.split("|");
        if (p[0] !== "c" || p.length !== 4 || !/^[a-z0-9]+$/.test(p[1]) || !ALLIN_SLABS.includes(Number(p[2])) || !(ALLIN_SPEEDS as string[]).includes(p[3])) continue;
        const t = String(raw).trim();
        ((courier[p[1]] ??= {})[p[2]] ??= {})[p[3] as AllinSpeed] = t === "" ? null : Number(t);
      }
      await m.saveAllinCard(prices, configFrom(fd), s.userId, courier);
      q = "allin=saved";
    }
  } catch (e) {
    q = `allinerr=${encodeURIComponent((e as Error).message.slice(0, 200))}`;
  }
  revalidatePath("/admin/pricing/");
  redirect(back(q));
}
