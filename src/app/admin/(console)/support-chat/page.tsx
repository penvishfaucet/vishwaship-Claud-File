import { Suspense } from "react";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { AdminInbox } from "@/components/support-chat/AdminInbox";

export const dynamic = "force-dynamic";

/** Support Chat inbox: customers' WhatsApp-style chats from the portal (each chat is also a ticket on the Tickets page). */
export default async function SupportChatPage() {
  const s = await requireStaff("tickets.read");
  return (
    <>
      <div className="page-h"><h1>Support Chat</h1><span className="small muted">Customers&apos; chats from the portal — replies reach them instantly (popup + badge) and by email.</span></div>
      <Suspense><AdminInbox canWrite={can(s.role, "tickets.write")} /></Suspense>
    </>
  );
}
