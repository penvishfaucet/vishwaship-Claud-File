# Online Store: customers' own domains (GoDaddy, Hostinger, Namecheap, BigRock, Cloudflare…)

## Why it did not work (found 2026-12-11)
1. `stores.vishwaship.in` (the CNAME target shown to customers) **did not exist** in DNS, so every customer's CNAME pointed nowhere.
2. Custom-domain routing was off (`STORE_CUSTOM_DOMAINS` not set). Hostinger Web Apps also answer only for domains attached in hPanel, so a customer's domain never reached the app anyway.
3. A bare domain (`brand.com`) showed "(shared when custom domains are switched on)" instead of a real record, and `brand.com.in` / `brand.net.in` were treated as sub-domains.
4. Nothing issued HTTPS certificates for customer domains (SSL stayed "not started" until someone changed it by hand).
5. On a customer's domain, the cart, checkout, search and buyer-account calls (`/api/store/...`) were rewritten into the storefront and returned 404.
6. DNS was checked through the server's own resolver, which can keep an old "not found" for hours.

## What the code does now
- **Records in each provider's own format.** The Host box shows `@`, `www`, `_vishwaship-verify.www` (the full name is shown under it). There are step-by-step tabs for GoDaddy, Hostinger, Namecheap, BigRock/ResellerClub, Cloudflare and other providers.
- **Bare domain → www.** Entering `brand.com` connects `www.brand.com` (a CNAME works at every provider). The customer forwards `brand.com` → `https://www.brand.com` (every provider has free forwarding). Both names reach the store.
- **Flexible DNS checks.** Lookups use public DNS (1.1.1.1 / 8.8.8.8). The TXT record is accepted on `_vishwaship-verify.<domain>` or on the domain itself. A Cloudflare-proxied CNAME, CNAME flattening and ALIAS records are also accepted. The check message names the wrong record ("It points to 160.153.0.10 now (an old A record, delete it)").
- **SSL is automatic** through Cloudflare for SaaS (`src/server/store/edge.ts`). When the DNS is correct, the domain is added and its certificate is issued and renewed by Cloudflare. Disconnecting a domain removes it.
- **Automatic re-checks.** Domains that are not live yet are re-checked every 10 minutes (`store.domains.check` job). The customer gets a portal alert ("Your store is live on …"), and the Domains page refreshes itself.
- **Buyers stay on the customer's domain** after online payment once it is live. Rate limits use the buyer's real IP behind the edge.

## One-time setup (owner, about 30 minutes)
Until this is done, the portal shows the records but domains never go live.

1. **Cloudflare account** (free) → *Add a site* → `vishwaship.in`. Cloudflare copies the current DNS records. Check that the mail (MX), Hostinger and any other records are there. At Hostinger (Domains → vishwaship.in → DNS / Nameservers), change the nameservers to the two Cloudflare gives you.
   - Keep the main site's records (`@`, `www`) **DNS only (grey cloud)**, so vishwaship.in itself keeps working exactly as today.
2. Cloudflare → `vishwaship.in` → **DNS** → add `A  stores  192.0.2.1`, **Proxied (orange)**. This is the CNAME target customers use.
3. **SSL/TLS → Custom Hostnames** → enable *Cloudflare for SaaS* (the first 100 domains are free; a card is needed on file) → *Fallback origin* = `stores.vishwaship.in` → Add.
4. **Workers & Pages → Create → Worker** named `vishwaship-store-edge`. Paste `scripts/store-edge-worker.js` and Deploy. Then in its *Settings → Variables*:
   - `ORIGIN` = `https://vishwaship.in`
   - `EDGE_KEY` = a long random secret (at least 24 letters/digits, e.g. from a password generator). Mark it *Encrypt*.
5. Same zone → **Workers Routes** → *Add route* `*/*` → worker `vishwaship-store-edge`. Add two more routes, `vishwaship.in/*` and `www.vishwaship.in/*`, with **Worker: None**, so the main site never goes through it.
6. **My Profile → API Tokens → Create token** → *Custom*: permission **Zone → SSL and Certificates → Edit**, zone resources **vishwaship.in**. Copy the token. Copy the **Zone ID** from the zone's Overview page.
7. **Hostinger → Web App → Environment variables**, then **Save and redeploy** (the routing is set when the app is built):
   - `STORE_EDGE_KEY` = the same secret as `EDGE_KEY`
   - `CLOUDFLARE_SAAS_ZONE_ID` = the Zone ID
   - `CLOUDFLARE_SAAS_TOKEN` = the token
   - `STORE_CNAME_TARGET` = `stores.vishwaship.in`
   - leave `STORE_A_RECORD` empty (bare domains are connected as www; see the note below)
8. **Test**: in a test customer's portal, go to Online Store → Domains → add `www.<a domain you own>`, add the two records and press *Check DNS*. Within about 15 minutes it should show *Live* and open over HTTPS.

Note: bare-domain A records (`STORE_A_RECORD`) need a fixed IP from the edge (Cloudflare "apex proxying", an Enterprise feature). Leave it empty; the www + forwarding route works for every provider.

## Support checklist (customer says "not working")
- Press *Check DNS*. The message names the record that is missing or wrong.
- Common mistakes: typing the full name where the provider adds the domain itself (`www.brand.com.brand.com`), an old `www` CNAME or parking A record left in place, a Cloudflare CNAME left orange (set it to grey), or adding the records at the old provider after the nameservers were moved elsewhere (records must go where the nameservers point).
- Admin → Online stores → the store still has the manual SSL selector for exceptional cases.
- The GoDaddy step-by-step PDF for customers is `docs/guides/GoDaddy-Domain-Connect-Guide.pdf`.
