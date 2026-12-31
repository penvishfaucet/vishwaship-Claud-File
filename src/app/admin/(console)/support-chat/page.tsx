import { Suspense } from "react";
import { pageSupport } from "@/server/support/access";
import { AdminInbox } from "@/components/support-chat/AdminInbox";

export const dynamic = "force-dynamic";

/** Support Chat: the boxes first, then the WhatsApp-style inbox of one box (every ticket is here and on the Tickets page). */
export default async function SupportChatPage() {
  const s = await pageSupport();
  return (
    <>
      <div className="page-h"><h1>Support Chat</h1><span className="small muted">Every ticket and chat, sorted by problem. Open a box to see its tickets; replies reach the customer at once and by email.</span></div>
      <Suspense><AdminInbox canWrite={s.canWrite} /></Suspense>
    </>
  );
}
