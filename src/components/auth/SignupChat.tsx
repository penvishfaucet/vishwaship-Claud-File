"use client";
import { MessageCircle } from "lucide-react";
import "@/styles/signup-chat.css";

/** The owner's WhatsApp (phone app only): a chat started here does not reach Sales360 by itself. */
const NUMBER = "919997404427";
const TEXT = "Hello Vishwaship team, I want to create my account and know the shipping rates. Please help me.";
const HREF = `https://wa.me/${NUMBER}?text=${encodeURIComponent(TEXT)}`;

/** Only reaches Meta when the visitor accepted cookies (the pixel is not loaded otherwise). */
const tell = () => (window as unknown as { fbq?: (...a: unknown[]) => void }).fbq?.("track", "Contact", { content_name: "Sign-up page WhatsApp" });

/** "Chat with the team" on /signup/ (owner 2026-12-19): a card under the form, and a round button that stays on phones. */
export function SignupChat() {
  return (
    <>
      <div className="su-chat">
        <div><b>Need help?</b><span>Ask about rates, pickup or your account. Our team replies on WhatsApp.</span></div>
        <a href={HREF} target="_blank" rel="noopener noreferrer" onClick={tell}><MessageCircle size={18} aria-hidden /> Chat with the team</a>
      </div>
      <a className="su-chat-float" href={HREF} target="_blank" rel="noopener noreferrer" onClick={tell}><MessageCircle size={18} aria-hidden /> Chat with the team</a>
    </>
  );
}
