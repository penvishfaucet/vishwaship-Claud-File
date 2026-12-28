import "server-only";
import { partnerLabel } from "@/lib/partner-panel";
import { partnerCodeFor } from "./specs";

/** The courier partner a shipment was booked through, e.g. { label: "Shipmozo B2B", code: "VISM002B2B" }. Staff only. */
export type BookedVia = { label: string; code: string | null };

export function bookedVia(provider: string, account: { adapter: string; cfg: unknown } | null | undefined, mode: string): BookedVia {
  const adapter = account?.adapter ?? provider;
  const cfg = (account?.cfg ?? {}) as Record<string, unknown>;
  const service = typeof cfg.service === "string" ? cfg.service : adapter === "delhivery_b2b" ? "B2B" : mode;
  return { label: partnerLabel(adapter, service), code: account ? partnerCodeFor(adapter, cfg) : null };
}
