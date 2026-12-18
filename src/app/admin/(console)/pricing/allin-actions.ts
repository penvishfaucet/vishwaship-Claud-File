"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/server/auth/session";
import { ALLIN_SLABS, ALLIN_SPEEDS, type AllinConfig, type AllinSpeed } from "@/lib/allin";

const back = (planId: string, q: string) => `/admin/pricing/?allinPlan=${encodeURIComponent(planId)}&${q}#allin`;

/** Settings typed in a Flat plan form (% and ₹ → bps and paise, selects → booleans); blank = keep. */
function configFrom(fd: FormData): Partial<AllinConfig> {
  const num = (k: string) => { const raw = String(fd.get(k) ?? "").trim(); const n = Number(raw); return raw !== "" && Number.isFinite(n) && n >= 0 ? n : undefined; };
  const pct = (k: string) => { const n = num(k); return n === undefined ? undefined : Math.round(n * 100); };
  const yes = (k: string) => { const v = fd.get(k); return v === null ? undefined : String(v) === "1"; };
  const out: Partial<AllinConfig> = { marginBps: pct("marginPct"), minMarginBps: pct("minMarginPct"), rtoBps: pct("rtoPct"), codCapPaise: pct("codCapRs"), codExtraBps: pct("codExtraPct"), includeCod: yes("includeCod"), includeRto: yes("includeRto") };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as Partial<AllinConfig>;
}

/** Admin → Pricing → Flat plans: create, work out from live costs, save hand-typed prices and settings, rename, delete. */
export async function allinAction(fd: FormData) {
  const s = await requireStaff("pricing.write");
  const op = String(fd.get("op") ?? "");
  let planId = String(fd.get("planId") ?? "allin") || "allin";
  const m = await import("@/server/pricing/allin");
  let q = "";
  try {
    const name = String(fd.get("name") ?? "").trim();
    if (op === "create") {
      const card = await m.createAllinPlan(name, configFrom(fd), s.userId);
      planId = card.id!; q = "allin=created";
    } else if (op === "delete") {
      await m.deleteAllinPlan(planId, s.userId);
      planId = "allin"; q = "allin=deleted";
    } else {
      if (name) await m.renameAllinPlan(planId, name, s.userId);
      if (op === "recalc") {
        const card = await m.recalcAllinCard(configFrom(fd), s.userId, planId);
        q = `allin=recalc-${Object.values(card.cells).reduce((t, c) => t + Object.keys(c).length, 0)}`;
      } else {
        const prices: Record<string, Partial<Record<AllinSpeed, number | null>>> = {};
        for (const g of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
          const raw = fd.get(`p-${g}-${sp}`);
          if (raw === null) continue;
          const t = String(raw).trim();
          (prices[String(g)] ??= {})[sp] = t === "" ? null : Number(t);
        }
        // per-courier prices: inputs "c|<courier key>|<slab>|<speed>"; COD charges: "cod|<courier key>"
        const courier: Record<string, Record<string, Partial<Record<AllinSpeed, number | null>>>> = {};
        const cod: Record<string, number | null> = {};
        for (const [field, raw] of fd.entries()) {
          const p = field.split("|");
          const t = String(raw).trim();
          if (p[0] === "cod" && p.length === 2 && /^[a-z0-9]+$/.test(p[1])) { cod[p[1]] = t === "" ? null : Number(t); continue; }
          if (p[0] !== "c" || p.length !== 4 || !/^[a-z0-9]+$/.test(p[1]) || !ALLIN_SLABS.includes(Number(p[2])) || !(ALLIN_SPEEDS as string[]).includes(p[3])) continue;
          ((courier[p[1]] ??= {})[p[2]] ??= {})[p[3] as AllinSpeed] = t === "" ? null : Number(t);
        }
        await m.saveAllinCard(prices, configFrom(fd), s.userId, courier, planId, cod);
        q = "allin=saved";
      }
    }
  } catch (e) {
    q = `allinerr=${encodeURIComponent((e as Error).message.slice(0, 200))}`;
  }
  revalidatePath("/admin/pricing/");
  redirect(back(planId, q));
}
