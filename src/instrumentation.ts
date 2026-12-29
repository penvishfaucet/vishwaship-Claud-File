/**
 * Runs once when the Node.js server starts.
 * 1. With DATABASE_URL (staging/production): apply migrations + owner bootstrap before serving requests
 *    (hosts like Hostinger don't run the `prestart` hook).
 * 2. Starts the in-process job loop (single instance). Node-only code lives in instrumentation-node.ts
 *    so it is never bundled for the edge runtime. Set WORKER_MODE=external to run `npm run worker` instead.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.DATABASE_URL) {
    const { runRelease } = await import("./server/db/release");
    try {
      // Next.js answers no request until this function returns, so the wait has a limit: a slow database must not hang the whole site.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const release = runRelease();
      release.catch(() => {}); // a failure after the limit is not an unhandled rejection
      await Promise.race([
        release,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("still running after 60 s, pages open meanwhile")), 60_000); }),
      ]).finally(() => clearTimeout(timer));
    } catch (e) {
      console.error("[release] FAILED:", (e as Error).message);
    }
  }
  if (process.env.WORKER_MODE !== "external") {
    await import("./instrumentation-node");
  }
}
