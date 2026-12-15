/**
 * Call lists (owner 2026-12-15): every open lead is in exactly one list, worked out from the calls logged on it —
 * never typed in. Not called yet → 1st call → 2nd call → 3rd call …; the last call not picked up → Not answered;
 * the customer asked to talk later → Call back later. The SQL twin is `callListSql` (server/sales360/calls.ts).
 */
import { waited } from "@/lib/crm";

export const CALL_LISTS = [
  { key: "none", label: "Not called yet" },
  { key: "c1", label: "1st call done" }, { key: "c2", label: "2nd call done" }, { key: "c3", label: "3rd call done" }, { key: "c4", label: "4th call done" }, { key: "c5", label: "5+ calls done" },
  { key: "na", label: "Not answered" },
  { key: "later", label: "Call back later" },
] as const;
export type CallList = (typeof CALL_LISTS)[number]["key"];
export const isCallList = (k: unknown): k is CallList => CALL_LISTS.some((x) => x.key === k);
export const callListLabel = (k: string) => CALL_LISTS.find((x) => x.key === k)?.label ?? k;
/** Last call was not picked up (also the old CRM's "switched off"). */
export const UNANSWERED = ["no_answer", "busy", "switched_off"];

/** Inside "Not called yet": how long the lead has waited since it came, or nobody even messaged it. */
export const WAIT_FILTERS = [
  { key: "nc", label: "No message either" }, { key: "1d", label: "Waiting 1+ day" }, { key: "3d", label: "Waiting 3+ days" }, { key: "7d", label: "Waiting 7+ days" },
] as const;
export const isWait = (k: unknown) => WAIT_FILTERS.some((x) => x.key === k);
export const waitDays = (k: string) => (/^\d+d$/.test(k) ? Number(k.slice(0, -1)) : 0);

type CallFacts = { callAttempts: number; lastCallOutcome: string | null; lastCallAt?: Date | null; createdAt: Date; firstMessagedAt?: Date | null; firstContactAt?: Date | null };
export function callListOf(l: Pick<CallFacts, "callAttempts" | "lastCallOutcome">): CallList {
  if (l.callAttempts <= 0) return "none";
  if (UNANSWERED.includes(l.lastCallOutcome ?? "")) return "na";
  if (l.lastCallOutcome === "callback") return "later";
  return `c${Math.min(5, l.callAttempts)}` as CallList;
}
/** One line for the card: "Not called yet · lead came 3 days ago · no message either". */
export function callLine(l: CallFacts, now = new Date()): string {
  const k = callListOf(l);
  if (k === "none") return `Not called yet · lead came ${waited(l.createdAt, now)} ago · ${l.firstMessagedAt || l.firstContactAt ? "message sent" : "no message either"}`;
  const n = `${l.callAttempts} call${l.callAttempts === 1 ? "" : "s"} made`;
  return `${callListLabel(k)}${k === "na" || k === "later" || k === "c5" ? ` · ${n}` : ""}${l.lastCallAt ? ` · last call ${waited(l.lastCallAt, now)} ago` : ""}`;
}
