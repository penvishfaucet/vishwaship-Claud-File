import { RahulLab } from "@/components/admin/RahulLab";
import { can } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { getRahulSettings } from "@/server/rahul/brain";
import { lastCall, lineReady } from "@/server/rahul/line";
import { voiceReady } from "@/server/rahul/voice";
import { aiReady } from "@/server/support-agent/ai";

export const dynamic = "force-dynamic";
export const metadata = { title: "Rahul (AI caller) — Vishwaship Admin" };

/** Admin → Rahul: practice calls with Vishwaship's own voice assistant, and his training. */
export default async function RahulPage() {
  const s = await requireStaff("tickets.read");
  const [settings, ready, voice, line, call] = await Promise.all([getRahulSettings(), aiReady(), voiceReady(), lineReady(), lastCall()]);
  return (
    <>
      <div className="page-h"><div><h1>राहुल: AI कॉलिंग (टेस्ट)</h1><p className="small muted" style={{ margin: "4px 0 0" }}>आप ग्राहक बनकर राहुल से माइक पर हिंदी में बात करें। दिमाग Claude है, सिस्टम Vishwaship का अपना।</p></div></div>
      {!ready && <p className="note small mb12">Claude की key नहीं लगी है: Admin → API Keys &amp; Services → Claude AI।</p>}
      <RahulLab settings={settings} ready={ready} voiceOn={voice} line={line} call={call} canTalk={can(s.role, "tickets.write")} canTrain={can(s.role, "integrations.write")} />
    </>
  );
}
