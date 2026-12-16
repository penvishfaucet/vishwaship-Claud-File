import { CallMe } from "@/components/portal/CallMe";
import { callMeView } from "@/server/callbacks";

/** The "Call me" button, or nothing for an account that does not have it. */
export async function CallMeSlot({ orgId, userId, orderId, topic }: { orgId: string; userId: string; orderId?: string; topic?: string }) {
  const v = await callMeView(orgId, userId).catch(() => null);
  return v ? <CallMe key={v.openDueAt ?? "new"} {...v} orderId={orderId} topic={topic} /> : null;
}
