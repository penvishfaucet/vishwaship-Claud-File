# Features that need third-party accounts or credentials

These parts of the spec are not faked. Each one is either shown as "Staff reported" or left out until the account exists.

| Feature | Needs | Today |
| --- | --- | --- |
| Verified calls: real duration, recording, call status | A telephony / cloud calling provider with an API (for example Exotel, Knowlarity, MyOperator, Ozonetel) and a virtual number | The salesperson calls from their phone and fills the call report; labelled **Staff reported** |
| AI call analysis (summary, sentiment from a recording) | Call recordings (above) plus speech-to-text | Typed or voice-to-text summary written by the salesperson |
| Google Meet links created automatically | Google Workspace + Calendar API (OAuth) | The salesperson pastes the meeting link |
| AnyDesk session check | AnyDesk business API | The AnyDesk ID can be noted; passwords are blocked from being saved |
| Native Android push (FCM) separate from Chrome | Firebase project | Web push through Chrome, delegated to the CRM app with its own channels and sounds |
| Verified WhatsApp from salespeople's own numbers | Not possible without reading personal chats (not allowed) | Only Vishwaship WhatsApp (Cloud API) messages are **Verified** |
| Play Store listing | Google Play developer account + Play App Signing fingerprint | APK download from vishwaship.in |
