# लैपटॉप खराब / चोरी / गुम हो जाए तो — Vishwaship रिकवरी गाइड

जाँच की तारीख: 9 दिसंबर 2026. इस फ़ाइल में कोई password या key नहीं है — सिर्फ़ यह कि कौन-सी चीज़ कहाँ है और कैसे वापस मिलेगी।

## 0. सबसे छोटा रास्ता — नया लैपटॉप, और पास में सिर्फ़ 3 login (GitHub, Hostinger, Claude)

इन तीन से वेबसाइट पर पूरा काम दोबारा शुरू हो जाता है। साइट इस बीच चलती रहती है।

**साथ में यह भी चाहिए:** वह ईमेल और फ़ोन जिन पर GitHub / Hostinger नए लैपटॉप से login करते समय verification code भेजते हैं। ईमेल का access न हो तो तीनों password होते हुए भी login अटक सकता है।

### Steps
1. नए लैपटॉप पर install करें: **Claude desktop app** (claude.ai/download), **Git** (git-scm.com), **Node.js 20 या नया** (nodejs.org). तीनों में सिर्फ़ Next-Next दबाना है।
2. Claude app खोलें, अपने Claude account से sign in करें, **Code** tab में जाएँ।
3. Claude को यह संदेश भेजें (ज्यों का त्यों):
   > GitHub repo `penvishfaucet/vishwaship-Claud-File` को `Projects\vishwaship-platform` फ़ोल्डर में clone करो, फिर `docs/DISASTER-RECOVERY.md` पढ़कर नए लैपटॉप का पूरा setup कर दो और local demo चलाकर दिखाओ।
4. GitHub की sign-in खिड़की अपने-आप खुलेगी — उसमें **आप खुद** `penvishfaucet` का password डालें। Password कभी Claude की चैट में न लिखें।
5. Claude बाकी काम खुद करेगा: `npm install`, local demo, और आगे के बदलाव। Site पर बदलाव भेजना पहले जैसा है: `main` पर push → Hostinger लगभग 5 मिनट में deploy करता है।
6. **Admin panel** (`vishwaship.in/admin`): पुराना password और फ़ोन का authenticator चल रहा हो तो सीधे login करें। न चले तो Hostinger panel → Environment variables → `OWNER_RESET_CODE` = कोई नया text (8+ अक्षर) → Save and redeploy → Runtime logs में `setup-password` link खोलें → काम होने पर variable हटा दें।
7. Hostinger panel → Environment variables से `APP_ENCRYPTION_KEY` देखकर password manager में save कर लें (अब यही उसकी अकेली कॉपी है)।

### Claude को आपसे क्या चाहिए
कोई password या key नहीं। सिर्फ़: (क) ऊपर वाला संदेश, (ख) GitHub की खिड़की में आपका खुद का sign-in, (ग) फ़ोल्डर की अनुमति वाले बटन पर "Allow".

### सिर्फ़ 3 login से क्या वापस आता है, क्या नहीं

| चीज़ | वापस आएगी? | कैसे |
| --- | --- | --- |
| चलती साइट, डोमेन, ईमेल | हाँ (कभी गई ही नहीं) | Hostinger |
| पूरा कोड, सारी branches | हाँ — जो push हो चुका था | GitHub |
| ग्राहक, ऑर्डर, wallet का डेटा | हाँ (कभी गया ही नहीं) | Neon; `DATABASE_URL` Hostinger के variables में है |
| Server की सारी settings और `APP_ENCRYPTION_KEY` | हाँ | Hostinger panel → Environment variables |
| Admin panel का access | हाँ | step 6 |
| Courier / Razorpay / WhatsApp की keys | हाँ | Database में encrypt होकर रखी हैं; कुछ दोबारा नहीं डालना |
| जो काम push नहीं हुआ था | **नहीं** | सिर्फ़ रिकवरी किट (pen drive) से |
| Android app की upload key | **नहीं** | किट से; वरना Play Console → App integrity → "Request upload key reset" (Google को कुछ दिन लगते हैं) |
| Claude के इस प्रोजेक्ट वाले नोट्स और पुरानी बातचीत | **नहीं** — वे लैपटॉप पर रहती हैं | नोट्स किट के `claude-memory/` से; वरना Claude `docs/` की फ़ाइलें पढ़कर काम समझ लेगा |
| Neon, storage, Razorpay, Meta आदि के panel का login | अलग से | हर एक पर "Forgot password" — इसलिए ईमेल का access सबसे ज़रूरी है |

## 1. सीधा जवाब

**लैपटॉप जाने से वेबसाइट बंद नहीं होगी।** https://vishwaship.in इस लैपटॉप पर नहीं चलती। वह Hostinger पर चलती है, कोड GitHub से लेती है और डेटा Neon में रखती है। लैपटॉप सिर्फ़ वह जगह है जहाँ से बदलाव किए जाते हैं।

लेकिन **4 चीज़ें आज सिर्फ़ इसी लैपटॉप पर हैं** (भाग 3). इनका बैकअप न हो तो वे हमेशा के लिए जा सकती हैं।

## 2. कौन-सी चीज़ कहाँ रहती है

| चीज़ | कहाँ रहती है | लैपटॉप गया तो |
| --- | --- | --- |
| चलती हुई वेबसाइट | Hostinger (Web Apps, Node.js) | चलती रहेगी |
| डोमेन `vishwaship.in`, DNS, ईमेल (mailbox) | Hostinger (nameserver `dns-parking.com`, mail `mx1/mx2.hostinger.com`) | सुरक्षित |
| कोड | GitHub: `penvishfaucet/vishwaship-Claud-File`, branch `main` (इस पर push होते ही site अपने-आप deploy होती है) | सुरक्षित — सिर्फ़ जो push हो चुका है |
| ग्राहक, ऑर्डर, wallet, सारा डेटा | Neon PostgreSQL | सुरक्षित |
| KYC और बाकी upload की हुई फ़ाइलें | S3-जैसा storage (Backblaze B2 / Cloudflare R2), Hostinger के `S3_*` variables में दर्ज | सुरक्षित |
| Courier, Razorpay, WhatsApp, email की keys | Database में, `APP_ENCRYPTION_KEY` से encrypt होकर (Admin → Integrations) | सुरक्षित — जब तक `APP_ENCRYPTION_KEY` है |
| Server की settings (`DATABASE_URL`, `APP_ENCRYPTION_KEY`, `S3_*` …) | Hostinger panel → Environment variables | सुरक्षित |

## 3. जो सिर्फ़ इस लैपटॉप पर है (असली जोखिम)

| # | चीज़ | लैपटॉप पर जगह | खो जाए तो |
| --- | --- | --- | --- |
| 1 | **`APP_ENCRYPTION_KEY` की दूसरी कॉपी** | `.env.production` (प्रोजेक्ट फ़ोल्डर) | एक कॉपी Hostinger में भी है। दोनों चली गईं तो सारी provider keys और KYC फ़ाइलें **हमेशा के लिए नहीं खुलेंगी**। यह key दोबारा नहीं बनाई जा सकती। |
| 2 | **Android app की upload key** | `C:\Users\j\.vishwaship\upload.jks` और `upload-keystore.properties` | Play Store पर app का नया version नहीं डाल पाएँगे। (Play App Signing चालू हो तो Google support से नई key लग सकती है — कई दिन लगते हैं।) |
| 3 | **जो काम अभी GitHub पर नहीं गया** | प्रोजेक्ट फ़ोल्डर | आज की स्थिति: 55 बदली हुई फ़ाइलें + 40 नई फ़ाइलें commit नहीं हुईं (Team module, India Post, Shopify app, migration 0082/0083), और branch `feat/share-tracking-link` का 1 commit push नहीं हुआ। लैपटॉप गया तो यह काम गया। |
| 4 | Staging server की SSH key | `C:\Users\j\.ssh\vishwaship_staging` | Server panel से नई key लगाई जा सकती है — नुकसान नहीं, सिर्फ़ मेहनत। |

इनके अलावा फ़ोल्डर में पड़ी फ़ाइलें `vishwaship_edited.mp4`, `Sales-Team-Process-Guide.pdf`, `COD-Remittance-Steps.pdf`, `man.jpg`, `whatsapp-profile-photo.jpg` भी सिर्फ़ यहीं हैं।

ज़रूरी नहीं (दोबारा बन जाता है): `node_modules`, `.next`, `.data` (सिर्फ़ demo/test डेटा), `dist`.

**Google Drive वाली कॉपी पर भरोसा न करें।** `G:\My Drive\…\Claude\vishwaship-platform` में 27 नवंबर के आसपास का पुराना कोड है और उसमें `.env.production` नहीं है।

## 4. आपकी "चाबियाँ" — ये accounts ही असली system हैं

हर account का login (email + password) एक password manager में रखें, और हर एक पर 2-step verification चालू करके उसके **backup codes** छापकर रखें।

| Account | किस काम का | कहाँ login |
| --- | --- | --- |
| **Hostinger** | Hosting, डोमेन, DNS, ईमेल, server की settings | hpanel.hostinger.com |
| **GitHub** (`penvishfaucet`) | सारा कोड | github.com |
| **Neon** | Database | console.neon.tech |
| **File storage** (Backblaze B2 या Cloudflare R2) | KYC / upload फ़ाइलें | उसी कंपनी का panel |
| **Google account** | Drive, Play Console (Android app), Firebase / Google sign-in, Search Console | google.com |
| **Claude** | यह सारा काम और बातचीत | claude.ai |
| Razorpay | Payment | dashboard.razorpay.com |
| Meta Business / WhatsApp (और AiSensy / WATI, जो इस्तेमाल हो) | WhatsApp संदेश | business.facebook.com |
| Courier panels: Shipmozo, Delhivery, Shiprocket, India Post, Shypfy, Velocity, Shiporax (जो चालू हों) | Booking और tracking | हर courier का अपना panel |
| Shopify Partners (अगर Shopify app बनाया है) | Shopify app की Client ID / Secret | partners.shopify.com |
| Resend / email provider | ग्राहकों को ईमेल | उसी कंपनी का panel |

**Admin panel का login** (`vishwaship.in/admin`): password + फ़ोन का authenticator app. फ़ोन या password खो जाए तो: Hostinger → Environment variables में `OWNER_RESET_CODE` = कोई नया text (8+ अक्षर) → Save and redeploy → Runtime logs में `setup-password` link आएगा। काम होने पर variable हटा दें। (विस्तार: `docs/HOSTING-HOSTINGER.md`)

सबसे ज़रूरी दो: **Hostinger और वह ईमेल जिससे ये सारे accounts बने हैं।** ईमेल का access गया तो बाकी सबका password reset भी नहीं होगा।

## 5. System — एक बार का काम, फिर हर हफ़्ते 2 मिनट

### एक बार (आज)
1. Hostinger panel → Environment variables खोलें और देखें कि वहाँ का `APP_ENCRYPTION_KEY` वही है जो लैपटॉप की `.env.production` में है। फिर उसे password manager में "Vishwaship APP_ENCRYPTION_KEY" नाम से save करें।
2. `upload-keystore.properties` में लिखे password भी password manager में save करें।
3. ऊपर की table के हर account पर 2-step verification और backup codes.
4. एक pen drive लगाकर रिकवरी किट बनाएँ (नीचे). Pen drive लैपटॉप के bag में **नहीं**, घर/ऑफ़िस में अलग रखें।
5. Neon console → Backup / Restore देखें कि कितने दिन पीछे तक restore हो सकता है। महीने में एक बार वहीं से database का export भी ले लें।

### रिकवरी किट बनाना (pen drive `E:` पर हो तो)
```powershell
powershell -ExecutionPolicy Bypass -File scripts/make-recovery-kit.ps1 -Dest "E:\"
```
इससे `vishwaship-recovery-kit_<तारीख>` फ़ोल्डर बनता है, जिसमें है:
- `secrets/` — `.env.production`, Android upload key + उसके password, staging SSH key
- `code/vishwaship-all-branches.bundle` — सारी branches और commits (जो GitHub पर नहीं गए, वे भी)
- `code/uncommitted-changes.patch` और `code/new-files/` — जो काम अभी commit नहीं हुआ
- `claude-memory/` — Claude के इस प्रोजेक्ट वाले नोट्स। नए लैपटॉप पर Claude से कहें: "किट का claude-memory फ़ोल्डर अपनी memory में वापस रखो"
- यह गाइड

किट में secrets हैं: इसे ईमेल, WhatsApp या GitHub पर कभी न डालें।

### हर हफ़्ते / हर बड़े काम के बाद
- काम commit और GitHub पर push हो (Claude से कहें: "commit और push कर दो")।
- महीने में एक बार, और Android key या `.env.production` बदलने पर, किट दोबारा बनाएँ।

## 6. नए लैपटॉप पर सब कुछ वापस चालू करना

वेबसाइट इस दौरान चलती रहती है। ये steps सिर्फ़ इसलिए हैं कि आप फिर से बदलाव कर सकें।

1. **पुराना लैपटॉप चोरी/गुम हुआ हो तो पहले यह:** GitHub, Hostinger, Google, Neon और Claude का password बदलें और "sign out from all devices" करें। Staging server से पुरानी SSH key हटाएँ।
2. नए लैपटॉप पर install करें: **Git** (git-scm.com), **Node.js 20 या नया** (nodejs.org), **Claude desktop app**.
3. कोड लाएँ:
   ```powershell
   git clone https://github.com/penvishfaucet/vishwaship-Claud-File.git C:\Users\<आपका-नाम>\Projects\vishwaship-platform
   ```
   GitHub login की खिड़की खुलेगी — `penvishfaucet` से sign in करें।
4. फ़ोल्डर के अंदर:
   ```powershell
   npm install
   ```
5. किट से वापस रखें:
   - `secrets\.env.production` → प्रोजेक्ट फ़ोल्डर में
   - `secrets\android\*` → `C:\Users\<आपका-नाम>\.vishwaship\` (और `upload-keystore.properties` में `storeFile=` का रास्ता नए नाम के हिसाब से ठीक करें)
   - `secrets\ssh\*` → `C:\Users\<आपका-नाम>\.ssh\`
6. जो काम GitHub पर नहीं था, वह किट से:
   ```powershell
   git fetch E:\vishwaship-recovery-kit_<तारीख>\code\vishwaship-all-branches.bundle "refs/heads/*:refs/heads/*"
   ```
   ```powershell
   git apply E:\vishwaship-recovery-kit_<तारीख>\code\uncommitted-changes.patch
   ```
   फिर `code\new-files\` के अंदर का सब कुछ प्रोजेक्ट फ़ोल्डर में copy करें। (patch उसी branch पर लगाएँ जो `KIT-CONTENTS.txt` में लिखी है।)
7. Local demo चलाने के लिए `.env.local` नाम की फ़ाइल बनाएँ जिसमें `NEXT_TELEMETRY_DISABLED=1` हो, फिर:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/dev-setup.ps1
   ```
   ```powershell
   npm run dev
   ```
8. Claude desktop app में यही फ़ोल्डर खोलें और काम जारी रखें। Site पर बदलाव भेजना पहले जैसा: `main` पर push → Hostinger अपने-आप deploy करता है।

## 7. बाकी मुसीबतें

| क्या हुआ | क्या करें |
| --- | --- |
| Hostinger account बंद / hosting खत्म | किसी भी Node.js hosting पर GitHub repo लगाएँ, `docs/HOSTING-HOSTINGER.md` वाले environment variables डालें (`DATABASE_URL` Neon console से, `APP_ENCRYPTION_KEY` password manager / किट से, `S3_*` storage panel से), फिर डोमेन का DNS नई जगह मोड़ें। |
| `APP_ENCRYPTION_KEY` हर जगह से खो गया | वापस नहीं आएगा। नया key बनाकर सारी provider keys Admin → Integrations में दोबारा डालनी होंगी; पुरानी KYC फ़ाइलें नहीं खुलेंगी। इसीलिए इसकी 3 कॉपी रखें: Hostinger, password manager, किट। |
| डोमेन renew नहीं हुआ | Site और ईमेल दोनों बंद। Hostinger में auto-renew चालू रखें और card की expiry देखते रहें। |
| Database में गलती से डेटा मिट गया | Neon console → Restore (point-in-time)। |
| GitHub account गया | किट का `vishwaship-all-branches.bundle` पूरा कोड है; नए GitHub account में push करके Hostinger को नए repo से जोड़ें। |
