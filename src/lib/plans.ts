/** Customer plans shared by server and client code (no secrets, no provider names shown to customers). */
/** Cheapest last: Bronze (everyone) → Silver → Gold → Platinum (owner 2026-12-04: the old Gold is now Platinum). */
export const PLAN_KEYS = ["bronze", "silver", "gold", "platinum"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];
export const PLAN_LABEL: Record<PlanKey | "standard", string> = { bronze: "Bronze", silver: "Silver", gold: "Gold", platinum: "Platinum", standard: "Standard" };
/** Best plan first (lowest prices). */
export const PLANS_BEST_FIRST: readonly PlanKey[] = ["platinum", "gold", "silver", "bronze"];
export const isPlanKey = (v: unknown): v is PlanKey => typeof v === "string" && (PLAN_KEYS as readonly string[]).includes(v);
/** Margin in bps per provider key ("*" = any other provider). */
export type PlanMargins = Record<string, number>;
export interface PlanRule { trialShipments: number; minRechargePaise: number }
/** What the calculator / booking screen knows about each plan (with an account: its countdown). */
export type PlanInfoView = Record<PlanKey, { label: string; trialShipments: number; minRechargePaise: number; used?: number; trialLeft?: number; activated?: boolean; canBook?: boolean }>;
