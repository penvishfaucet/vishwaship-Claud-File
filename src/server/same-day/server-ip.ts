import "server-only";
import { isIPv4 } from "node:net";
import { safeFetch } from "@/server/security/safe-fetch";

/** Two unrelated services that answer with the caller's address. Neither is told anything about us. */
const ECHO = [
  { host: "api.ipify.org", url: "https://api.ipify.org/", read: (t: string) => t.trim() },
  { host: "www.cloudflare.com", url: "https://www.cloudflare.com/cdn-cgi/trace", read: (t: string) => /^ip=(.+)$/m.exec(t)?.[1].trim() ?? "" },
];

/**
 * The public IPv4 this server uses for OUTGOING calls: the one Porter must whitelist for its test (UAT) system.
 * It is not the website's own address (that is a CDN). Goes out the same way as the Porter calls (safeFetch, IPv4)
 * and asks several times, because shared hosting may leave through more than one address.
 */
export async function serverIp(): Promise<{ ok: boolean; message: string }> {
  const seen = new Set<string>();
  let answers = 0;
  for (let round = 0; round < 3; round++) {
    const got = await Promise.all(ECHO.map(async (e) => {
      try { const r = await safeFetch(e.url, { timeoutMs: 8_000, allowedHosts: [e.host] }); return r.ok ? e.read(await r.text()) : ""; } catch { return ""; }
    }));
    for (const ip of got) if (isIPv4(ip)) { answers++; seen.add(ip); }
  }
  if (!answers) return { ok: false, message: "Could not find the server IP right now. Please try again in a minute." };
  const list = [...seen].join(", ");
  return seen.size === 1
    ? { ok: true, message: `Server IP: ${list} (same in all ${answers} checks)` }
    : { ok: false, message: `This server uses more than one IP: ${list}. Porter must whitelist all of them, or we need a fixed IP.` };
}
