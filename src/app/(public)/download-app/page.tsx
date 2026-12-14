import { BellRing, CheckCircle2, Download, LogIn, MessageSquareHeart, Printer, Share, ShieldCheck, Smartphone, SquarePlus, Wallet, Zap } from "lucide-react";
import { AppFeedbackForm } from "@/components/app/AppFeedbackForm";
import { ChromeInstall } from "@/components/app/ChromeInstall";
import { downloadQr } from "@/components/app/AppBeta";
import { ANDROID_RELEASE as R } from "@/lib/android-release";
import { SITE } from "@/lib/site";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta("/download-app/", "Download the Vishwaship App (Beta) — Android & iPhone", "Try the Vishwaship courier app before its Play Store and App Store launch: stay signed in, instant delivery and COD alerts, faster booking and tracking. Same account as the website.");

/**
 * Download App — Beta (owner 2026-12-14): test version before the Play Store / App Store launch. Android = direct APK,
 * iPhone = Add to Home Screen. Customers use it for a few days and send feedback from the form below.
 */
export default async function DownloadAppPage() {
  const qr = await downloadQr();
  return (
    <div className="abd">
      <section className="abd-hero">
        <div className="abd-wrap abd-hero-in">
          <div>
            <span className="abp-badge">TEST VERSION · BETA</span>
            <h1>The Vishwaship App</h1>
            <p className="abd-lead">
              This is a <b>test version</b> of our app, released before we launch it on the <b>Google Play Store</b> and <b>Apple App Store</b>.
              Please download it, <b>use it for a few days</b>, and share your feedback. Our team will then launch it properly on the stores.
            </p>
            <p className="abd-hi">यह हमारे ऐप का टेस्ट वर्ज़न है — Play Store / App Store पर लॉन्च से पहले। कृपया इसे कुछ दिन इस्तेमाल करें और अपना फ़ीडबैक ज़रूर दें।</p>
            <div className="abd-cta">
              {R.apkReady
                ? <a className="abp-go" href={R.file} download><Download size={18} aria-hidden /> Download for Android <small>v{R.versionName} · {R.sizeMb} MB · {R.minAndroid}+</small></a>
                : <a className="abp-go" href="#android"><Download size={18} aria-hidden /> Install on Android</a>}
              <a className="abd-ghost" href="#iphone"><Smartphone size={17} aria-hidden /> Install on iPhone</a>
            </div>
            <p className="abd-trust"><ShieldCheck size={16} aria-hidden /> Official app by Vishwaship · safe &amp; verified · no ads · same account and wallet as the website</p>
          </div>
          <div className="abd-qr">
            <img src={qr} alt="QR code to open this page on your phone" width={176} height={176} />
            <b>On a computer?</b>
            <span>Scan with your phone camera to open this page on your phone.</span>
          </div>
        </div>
      </section>

      <section className="abd-wrap abd-feat">
        {[
          { i: LogIn, t: "Sign in once", d: "No logging in again and again — the app keeps you signed in on your phone." },
          { i: BellRing, t: "Instant notifications", d: "Picked up, delivered, NDR, COD remitted, wallet and ticket replies — the moment they happen." },
          { i: Zap, t: "Faster booking", d: "Opens straight to your dashboard. Create orders, compare rates and book in seconds." },
          { i: Printer, t: "Labels & tracking", d: "Print labels, share tracking links and check every shipment on the go." },
          { i: Wallet, t: "Wallet & COD", d: "Recharge, passbook and COD remittance — the same wallet as the website." },
          { i: ShieldCheck, t: "Same account", d: "Everything stays in sync with vishwaship.in — orders, wallet, tickets and settings." },
        ].map((f) => (
          <div key={f.t} className="abd-fc"><f.i size={22} aria-hidden /><b>{f.t}</b><span>{f.d}</span></div>
        ))}
      </section>

      <section className="abd-wrap abd-steps">
        {!R.apkReady && (
          <div className="abd-card" id="android">
            <h2><Smartphone size={20} aria-hidden /> Android — install in 1 minute</h2>
            <ChromeInstall big />
            <p className="abd-hi" style={{ marginTop: 10 }}>हिंदी: Chrome में vishwaship.in खोलें → ऊपर ⋮ मेनू → <b>Install app</b> / <b>Add to Home screen</b> → <b>Install</b> → Home screen से Vishwaship खोलें और एक बार लॉगिन करें।</p>
          </div>
        )}
        {R.apkReady && <div className="abd-card" id="android">
          <h2><Smartphone size={20} aria-hidden /> Android — install in 1 minute</h2>
          <ol>
            <li>Tap <b>Download for Android</b> on this page (open it on your phone).</li>
            <li>Open the downloaded file. If the phone asks, allow your browser to <b>install unknown apps</b>.</li>
            <li>If <b>Google Play Protect</b> shows a message, tap <b>More details → Install anyway</b>. This only appears because the app is not on the Play Store yet — it is the official Vishwaship app.</li>
            <li>Open <b>Vishwaship</b>, log in once, then turn on <b>More → Notifications</b>.</li>
          </ol>
          <p className="abd-hi">हिंदी: फ़ोन पर <b>Download for Android</b> दबाएँ → फ़ाइल खोलें → <b>Install</b> (Play Protect पूछे तो <b>Install anyway</b>) → ऐप खोलकर एक बार लॉगिन करें → <b>More → Notifications</b> चालू करें।</p>
          <p className="abd-small">Already have the older Vishwaship app? This version installs over it — no need to uninstall.</p>
        </div>}
        <div className="abd-card" id="iphone">
          <h2><Smartphone size={20} aria-hidden /> iPhone — add to Home Screen</h2>
          <ol>
            <li>Open <b>vishwaship.in/portal</b> in <b>Safari</b> and log in.</li>
            <li>Tap <Share size={15} aria-label="Share" /> <b>Share</b> at the bottom of the screen.</li>
            <li>Tap <SquarePlus size={15} aria-hidden /> <b>Add to Home Screen</b>, then <b>Add</b>.</li>
            <li>Open <b>Vishwaship</b> from your Home Screen and turn on <b>More → Notifications</b>.</li>
          </ol>
          <p className="abd-hi">हिंदी: Safari में vishwaship.in/portal खोलें → नीचे <b>Share</b> → <b>Add to Home Screen</b> → <b>Add</b> → Home Screen से ऐप खोलें।</p>
        </div>
      </section>

      <section className="abd-wrap abd-fb" id="feedback">
        <div className="abd-card">
          <h2><MessageSquareHeart size={20} aria-hidden /> Share your feedback</h2>
          <p className="abd-small" style={{ marginTop: 0 }}>Used the app for a few days? Tell us what works and what to improve — every message is read by the Vishwaship team before the store launch.</p>
          <AppFeedbackForm />
        </div>
        <div className="abd-card abd-faq">
          <h2><CheckCircle2 size={20} aria-hidden /> Good to know</h2>
          <details open><summary>Is it safe?</summary><p>Yes. It is the official Vishwaship app, signed by Vishwaship and downloaded only from vishwaship.in. It has no ads and asks only for notification permission. Payments work exactly as on the website.</p></details>
          <details><summary>Why is it not on the Play Store yet?</summary><p>This is the test (beta) version. After customers use it and share feedback, our team will launch it on the Google Play Store and Apple App Store.</p></details>
          <details><summary>Will my orders and wallet be the same?</summary><p>Yes — it is the same account. Everything you do in the app shows on the website and in the app at the same time.</p></details>
          <details><summary>Do I have to log in every time?</summary><p>No. Log in once and you stay signed in while you keep using the app. Logging out or changing your password signs you out.</p></details>
          <p className="abd-small">Questions? Email <a href={`mailto:${SITE.email}`}>{SITE.email}</a>. To delete your account see <a href="/account-deletion/">Account deletion</a>. APK SHA-256: <code style={{ wordBreak: "break-all" }}>{R.sha256}</code></p>
        </div>
      </section>
    </div>
  );
}
