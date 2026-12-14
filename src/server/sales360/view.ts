import "server-only";
import { SOURCE_LABEL, istShort, telLink, waLink, fillTemplate } from "@/lib/crm";
import { QUALITIES, leadRef, qualityLabel, stageLabel } from "@/lib/sales360";
import { inCadence, stepLabel } from "@/lib/sales360-cadence";
import type { Lead } from "./core";

/** Display helpers for Sales360 pages (IST times, links). */
export const toneOf = (q: string) => QUALITIES.find((x) => x.key === q)?.tone ?? "grey";
export const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
export const ordersText = (l: Pick<Lead, "monthlyShipments" | "volume">) => (l.monthlyShipments != null ? l.monthlyShipments.toLocaleString("en-IN") : l.volume || "Unknown");
export function nextText(l: Pick<Lead, "nextFollowUpAt" | "stage" | "firstContactAt" | "assignedTo"> & Partial<Pick<Lead, "cadenceNext" | "cadenceNextAt">>, now = new Date()) {
  if (l.stage === "closed") return { text: "Closed", overdue: false };
  if (!l.assignedTo) return { text: "Assign a salesman first", overdue: true };
  if (l.cadenceNextAt && l.cadenceNextAt <= now && (!l.nextFollowUpAt || l.nextFollowUpAt > now)) return { text: `${stepLabel(l.cadenceNext)} due · ${istShort(l.cadenceNextAt)}`, overdue: true };
  if (l.nextFollowUpAt) return { text: `${l.nextFollowUpAt < now ? "Overdue · " : ""}${istShort(l.nextFollowUpAt)}`, overdue: l.nextFollowUpAt < now };
  if (!l.firstContactAt) return { text: "First call", overdue: false };
  return { text: "—", overdue: false };
}
export function links(l: Pick<Lead, "mobile" | "name">, intro: string) {
  return l.mobile ? { tel: telLink(l.mobile), wa: waLink(l.mobile, fillTemplate(intro, l.name)) } : { tel: "", wa: "" };
}
export function toRow(l: Lead, names: Map<string, string>, intro: string, now = new Date()) {
  const n = nextText(l, now);
  return {
    id: l.id, ref: leadRef(l.leadNo), name: l.name, company: l.company ?? "", mobile: l.mobile ?? "", ...links(l, intro),
    source: SOURCE_LABEL[l.source] ?? l.source, orders: ordersText(l), quality: qualityLabel(l.quality), qualityTone: toneOf(l.quality),
    stage: stageLabel(l.stage), score: l.score, unassigned: !l.assignedTo && l.stage !== "closed" && l.stage !== "converted",
    plan: l.cadenceStartAt && inCadence(l.stage) ? `Msg ${Math.min(5, l.waSteps)}/5 · Call ${Math.min(5, l.callAttempts)}/5` : "", owner: l.assignedTo ? names.get(l.assignedTo) ?? "—" : "Unassigned", next: n.text, overdue: n.overdue, created: istShort(l.createdAt),
  };
}
