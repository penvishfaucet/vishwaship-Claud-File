import { runDueJobs } from "./server/jobs/runner";
import { scheduleSweeps } from "./server/jobs/handlers";
import { jobsHeartbeat } from "./server/jobs/heartbeat";

/**
 * In-process background loop (every 15 s): schedule the periodic sweeps (tracking polls, COD, store …), then run due jobs.
 * Sweeps and jobs fail independently, and a tick that hangs (a stuck network call) no longer blocks every later tick:
 * after 4 minutes the next tick runs anyway (jobs are claimed with SKIP LOCKED, so overlapping ticks are safe).
 */
const g = globalThis as unknown as { __vsWorker?: boolean };
const STUCK_MS = 4 * 60_000;
if (!g.__vsWorker) {
  g.__vsWorker = true;
  let runningSince = 0;
  setInterval(async () => {
    if (runningSince && Date.now() - runningSince < STUCK_MS) return;
    if (runningSince) console.error("[jobs] previous tick still running after 4 min; starting a new one");
    const me = Date.now();
    runningSince = me;
    jobsHeartbeat.tickAt = new Date(me); jobsHeartbeat.lastError = null;
    try { await scheduleSweeps(); } catch (e) { jobsHeartbeat.lastError = `sweeps: ${(e as Error).message}`.slice(0, 200); console.error("[jobs] sweeps", (e as Error).message); }
    try { jobsHeartbeat.lastRan = await runDueJobs(40); } catch (e) { jobsHeartbeat.lastError = `jobs: ${(e as Error).message}`.slice(0, 200); console.error("[jobs]", (e as Error).message); }
    jobsHeartbeat.doneAt = new Date();
    if (runningSince === me) runningSince = 0;
  }, 15_000);
  // Stay awake (2026-12-17): the host puts an app without visitors to sleep. The next visitor then waited 3-9 seconds for it
  // to start again, and this loop (tracking, emails, WhatsApp) stood still meanwhile. One tiny request to our own public
  // address every 2 minutes counts as a visit. Only on the live site (an https APP_URL).
  const self = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (process.env.NODE_ENV === "production" && self?.startsWith("https://")) {
    const open = (path: string) => fetch(self + path, { cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(20_000) }).then((r) => r.arrayBuffer()).catch(() => {});
    setInterval(() => { void open(`/api/public/version/?awake=${Date.now()}`); }, 120_000);
    // after a start the first opening of each page is slow (its code is loaded then, home took 6 seconds): do it ourselves, one by one
    setTimeout(async () => {
      for (const p of ["/", "/login/", "/signup/", "/track/", "/portal/", "/portal/orders/", "/portal/orders/new/", "/portal/recharge/", "/admin/login/", "/admin/", "/admin/shipments/", "/admin/customers/", "/admin/sales360/", "/admin/sales360/leads/", "/admin/tickets/", "/crm/login/"]) await open(p);
    }, 4_000);
  }
}
