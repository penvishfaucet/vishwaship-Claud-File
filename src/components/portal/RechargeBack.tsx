"use client";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";

/** Back to the page the customer came from; opened directly (app shortcut, WhatsApp link) → Home. */
export function RechargeBack() {
  const router = useRouter();
  return <button type="button" className="rc-top-back" aria-label="Back" onClick={() => (window.history.length > 1 ? router.back() : router.push("/portal/"))}><ChevronLeft size={24} aria-hidden /></button>;
}
