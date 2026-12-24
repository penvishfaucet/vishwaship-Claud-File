import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { courierGaveBack } from "./service";

/**
 * The courier partner answered a weight dispute (by mail, or pasted from its panel). Owner 2026-12-24: accepted or waived →
 * the customer gets the full charge back by itself; refused → it stays debited and the customer is told.
 * Moves money, so: only a sender we know (checked by the caller), and only when the words that say so really stand in the
 * reply. Everything unclear, and a part refund, rings the bell.
 */
export async function settleWeightFromReply(esc: { id: string; shipmentId: string | null; issueType: string; awb: string }, reply: string, ourMail: string): Promise<"refunded" | "stands" | "bell" | "none"> {
  if (!esc.shipmentId) return "none";
  const db = await getDb(), W = schema.weightDisputes;
  const [d] = await db.select().from(W).where(eq(W.shipmentId, esc.shipmentId)).limit(1);
  if (!d || !["disputed", "charged"].includes(d.status) || !(d.chargePaise > 0)) return "none";
  if (esc.issueType !== "weight_dispute" && (d.calc as { disputeEsc?: string } | null)?.disputeEsc !== esc.id) return "none";
  const bell = async (what: string) => {
    await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "weight_dispute", href: `/admin/disputes/?id=${d.id}`, perm: "shipments.read", title: `Weight dispute AWB ${esc.awb}: ${what}`.slice(0, 200) });
    return "bell" as const;
  };
  let r: { decision: string; quote: string };
  try { r = await (await import("@/server/support-agent/ai")).readWeightAnswer({ awb: esc.awb, reply, ourMail }); }
  catch (e) { console.error("[weight answer]", (e as Error).message); return bell("the courier answered but it could not be read automatically. Press Charge (stays debited) or Waive (refund)"); }
  if (r.decision === "none") return "none";
  const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  if (flat(r.quote).length < 4 || !flat(reply).includes(flat(r.quote))) return bell("the courier's answer is not clear. Read it, then press Charge or Waive");
  if (r.decision === "partly") return bell(`the courier takes back only a part ("${r.quote}"). Credit that part by wallet adjustment`);
  if (r.decision === "accepted") return (await courierGaveBack(d.shipmentId, 0, "partner_reply")) === "refunded" ? "refunded" : "none";
  if (d.status !== "disputed") return "none";
  if (!d.chargedAt) return bell("the courier refused, and nothing is debited yet. Check the weight, then press Charge or Waive");
  const { resolveWeightDispute } = await import("@/server/admin/disputes");
  await resolveWeightDispute(d.id, "charge", null);
  return "stands";
}
