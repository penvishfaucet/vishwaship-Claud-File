"use client";
import { useEffect, useState } from "react";
import { isAndroid, isIos } from "@/components/app/app-client";
import { OWNER_ALERT_APP } from "@/lib/owner-alert";

type Device = { id: string; label: string; at: string };
type Answer = { publicKey?: string; id?: string; devices?: Device[]; error?: { message?: string } };
const API = "/api/admin/owner-alert/";
const bytes = (b64: string) => Uint8Array.from(atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hexId = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** Connect this phone to the ringing alert, test it, and see or remove the connected phones. */
export function OwnerAlertCard() {
  const [list, setList] = useState<Device[] | null>(null);
  const [mine, setMine] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [os, setOs] = useState<"android" | "ios" | "other">("other");
  const [oldApp, setOldApp] = useState(false);

  const call = async (body?: object): Promise<Answer> => {
    const r = await fetch(API, body ? { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { credentials: "include" });
    const j = (await r.json().catch(() => ({}))) as Answer;
    if (!r.ok) throw new Error(j.error?.message ?? "नहीं हो पाया। दोबारा कोशिश कीजिए।");
    if (j.devices) setList(j.devices);
    return j;
  };
  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };
  useEffect(() => {
    setOs(isIos() ? "ios" : isAndroid() ? "android" : "other");
    setOldApp(Number(/(?:^|; )vs_appv=(\d+)/.exec(document.cookie)?.[1] ?? 0) < OWNER_ALERT_APP.versionCode);
    call().catch((e) => setMsg({ ok: false, text: (e as Error).message }));
    (async () => {
      const sub = supported() ? await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription() : null;
      if (sub) setMine(await hexId(sub.endpoint));
    })().catch(() => {});
  }, []);

  const turnOn = () => run(async () => {
    if (!supported()) throw new Error(os === "ios" ? "iPhone पर पहले साइट को Home Screen पर जोड़िए, फिर वहाँ से खोलकर चालू कीजिए।" : "इस ब्राउज़र में नोटिफिकेशन नहीं चलते। Vishwaship ऐप या Chrome में खोलिए।");
    if ((await Notification.requestPermission()) !== "granted") throw new Error("फ़ोन में नोटिफिकेशन बंद हैं। Settings → Apps → Vishwaship → Notifications में जाकर Allow कीजिए, फिर दोबारा दबाइए।");
    const { publicKey } = await call();
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    const key = bytes(publicKey!);
    let sub = await reg.pushManager.getSubscription();
    const cur = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (sub && cur && (cur.length !== key.length || cur.some((b, i) => b !== key[i]))) { await sub.unsubscribe(); sub = null; }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = await call({ op: "add", ...sub.toJSON() });
    setMine(j.id!);
    return "यह फ़ोन जुड़ गया। अब “टेस्ट अलर्ट बजाएँ” दबाइए।";
  });
  const on = !!list?.some((d) => d.id === mine);

  return (
    <section className="card mt16" style={{ padding: 18 }} id="owner-alert">
      <h2 className="b" style={{ fontSize: 16, marginTop: 0 }}>ज़रूरी ग्राहक का अलर्ट (आपके फ़ोन पर)</h2>
      <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>
        ग्राहक परेशान हो, बात करना चाहे, या उसकी कॉल छूट जाए, तो यह फ़ोन अलग घंटी के साथ बजेगा। अलर्ट दबाते ही उस ग्राहक की चैट खुलेगी। रात 10 से सुबह 8 बजे तक अलर्ट साधारण आवाज़ में आएगा।
      </p>
      {os === "android" && oldApp && (
        <p className="small" style={{ maxWidth: 780 }}><b>पहले:</b> अलग घंटी के लिए नया ऐप डालिए, फिर इसी ऐप से यह पेज खोलिए।{" "}
          <a className="btn btn-sm btn-orange" href={OWNER_ALERT_APP.file} download>नया ऐप डाउनलोड करें ({OWNER_ALERT_APP.versionName})</a></p>
      )}
      {os === "ios" && <p className="small muted">iPhone पर अलर्ट आएगा, पर उसकी आवाज़ फ़ोन की साधारण आवाज़ ही रहेगी।</p>}
      <div className="row wrap" style={{ gap: 10 }}>
        {!on && <button type="button" className="btn btn-orange" disabled={busy || !list} onClick={turnOn}>इस फ़ोन पर अलर्ट चालू करें</button>}
        {on && <button type="button" className="btn btn-orange" disabled={busy} onClick={() => run(async () => { await call({ op: "test", id: mine }); return "टेस्ट अलर्ट भेज दिया। कुछ सेकंड में फ़ोन बजेगा।"; })}>टेस्ट अलर्ट बजाएँ</button>}
      </div>
      {msg && <p className={`small mt8 ${msg.ok ? "t-credit" : "err"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      {list && list.length > 0 && (
        <ul className="small" style={{ listStyle: "none", padding: 0, margin: "14px 0 0" }}>
          {list.map((d) => (
            <li key={d.id} className="row wrap" style={{ gap: 10, alignItems: "center", padding: "6px 0" }}>
              <span>{d.label}{d.id === mine ? " (यही फ़ोन)" : ""} · {new Date(d.at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })} से चालू</span>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run(async () => { await call({ op: "remove", id: d.id }); return "हटा दिया। उस पर अब अलर्ट नहीं आएगा।"; })}>हटाएँ</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
