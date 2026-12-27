# Rahul's voice server

Carries the live sound of Rahul's phone calls between Vobiz and Sarvam. The website thinks (Claude, rules, keys); this
server only listens and plays. The website's own host (Hostinger web hosting) accepts no incoming WebSockets, so it needs
a small VPS: 1 CPU and 1 GB RAM are plenty, Ubuntu 24.04, data centre in Mumbai (Indian call sound must stay in India).

## Set up (once)
1. DNS: an A record `line.vishwaship.in` → the VPS address.
2. On the VPS: Node.js 22, Caddy, and this folder in `/opt/voice-line`; there `npm ci --omit=dev`.
3. `/etc/voice-line.env`, readable by root only (`chmod 600`):
   ```
   SITE_URL=https://vishwaship.in
   LINE_SECRET=<openssl rand -hex 32>
   SARVAM_API_KEY=<the same key as in Admin>
   PORT=8080
   ```
4. `/etc/systemd/system/voice-line.service`, then `systemctl enable --now voice-line`:
   ```
   [Unit]
   After=network-online.target
   [Service]
   EnvironmentFile=/etc/voice-line.env
   WorkingDirectory=/opt/voice-line
   ExecStart=/usr/bin/node server.mjs
   DynamicUser=yes
   Restart=always
   [Install]
   WantedBy=multi-user.target
   ```
5. `/etc/caddy/Caddyfile` (gives https by itself), then `systemctl reload caddy`. Firewall: only 22, 80 and 443 open.
   ```
   line.vishwaship.in {
     reverse_proxy 127.0.0.1:8080
   }
   ```
6. Admin → API Keys & Services → Vobiz: address `line.vishwaship.in` and the LINE_SECRET → Save → Test connection → ON.
7. Admin → Rahul → "मेरे फ़ोन पर कॉल करो". It rings only the test number saved in step 6.

## Good to know
- Tests, without any account: `npm ci && npm test`.
- Not yet tried against the real Vobiz and Sarvam; message formats are from their documentation of 26 Dec 2026.
- Rahul's answer arrives and plays sentence by sentence. It is asked for `earlyMs` after the last new word and thrown away if the
  buyer goes on; the turn ends after `pauseMs` of silence; "जी" plays when no answer has come `nodMs` later. All in `start()`.
- Nothing is recorded or stored here. At most 5 calls at once and 5 minutes per call (`maxCalls`, `maxCallMs`).
- Before customers are called: a 1601-series number and declaring the AI calls to the operator (TRAI).
