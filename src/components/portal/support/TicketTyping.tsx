"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { TypingDots } from "@/components/support-chat/TypingDots";

/** Last line of a ticket's conversation: "typing…" while our reply is being written; the reply then shows at once. */
export function TicketTyping({ ticketId, count }: { ticketId: string; count: number }) {
  const router = useRouter();
  const [typing, setTyping] = useState(false);
  const shown = useRef(count); shown.current = count;
  useEffect(() => {
    let stop = false, busy = false;
    const tick = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const r = await fetch(`/api/portal/support/tickets/${ticketId}/typing/`, { cache: "no-store" });
        const j = r.ok ? (await r.json()) as { typing: boolean; messages: number } : null;
        if (stop) return;
        setTyping(!!j?.typing);
        if (j && j.messages !== shown.current) router.refresh();
      } catch { if (!stop) setTyping(false); } finally { busy = false; }
    };
    void tick();
    const t = setInterval(() => void tick(), 4000);
    return () => { stop = true; clearInterval(t); };
  }, [ticketId, router]);
  if (!typing) return null;
  return <li className="chat-msg them"><small className="who">Vishwaship Support is typing…</small><span><TypingDots /></span></li>;
}
