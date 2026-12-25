import { NextResponse } from "next/server";
import { z } from "zod";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { RahulError, rahulTurn, saveRahulSettings } from "@/server/rahul/brain";
import { rateLimit } from "@/server/security/rate-limit";
import { RAHUL_MAX_LINES } from "@/lib/rahul";

const t = (n: number) => z.string().trim().max(n);
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("turn"),
    facts: z.object({ buyerName: t(60).min(1), storeName: t(100), product: t(100), courier: t(60), codAmount: z.number().min(0).max(1_000_000), address: t(300), failReason: t(200), attempt: z.number().int().min(1).max(9) }),
    turns: z.array(z.object({ who: z.enum(["rahul", "buyer"]), text: t(1000).min(1) })).min(2).max(RAHUL_MAX_LINES * 2) }),
  z.object({ op: z.literal("settings"), name: t(30), training: t(6000), speed: z.number().min(0.7).max(1.4) }),
]);

/** Admin → Rahul, practice calls. No phone call is made and no order, NDR case or courier is touched. */
export async function POST(req: Request) {
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const b = p.data;
  const s = await apiStaff(b.op === "settings" ? "integrations.write" : "tickets.write");
  if (!s) return apiError(403, "forbidden", "You don't have permission for this");
  if (b.op === "settings") {
    const settings = await saveRahulSettings(b);
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "rahul.settings", details: { name: settings.name, speed: settings.speed, trainingLength: settings.training.length } });
    return NextResponse.json({ ok: true, settings });
  }
  if (b.turns[b.turns.length - 1].who !== "buyer") return apiError(422, "validation_error", "The buyer speaks before Rahul answers");
  const rl = await rateLimit(`rahul:${s.userId}`, 300, 3600); // each line costs a little Claude credit
  if (!rl.ok) return apiError(429, "rate_limited", "एक घंटे में बहुत टेस्ट हो गए। थोड़ी देर बाद करें।");
  try {
    return NextResponse.json({ ok: true, ...(await rahulTurn(b.facts, b.turns)) });
  } catch (e) {
    if (e instanceof RahulError) return apiError(502, "provider_error", e.message);
    console.error("[rahul] turn", (e as Error).message);
    return apiError(500, "internal_error", "कुछ गड़बड़ हुई। फिर से कोशिश करें।");
  }
}
