/**
 * Optional Better Stack (betterstack.com) integration.
 *
 * Better Stack is monitoring/observability, not a host: Medora still runs on
 * the Oracle Cloud VM (or desktop), and Better Stack watches it from outside.
 *
 * Two env-gated mechanisms, both off by default and never required:
 *
 * 1. Uptime monitor (no code needed): point a Better Stack HTTP monitor at
 *    `https://<domain>/healthz` (minimal `{"status":"ok"}`) or
 *    `https://<domain>/api/health`. Expect HTTP 200 and keyword `"ok"`.
 *
 * 2. Heartbeat (this module): if `BETTERSTACK_HEARTBEAT_URL` is set to the
 *    heartbeat URL from the Better Stack dashboard, the server pings it on an
 *    interval so Better Stack alerts when pings stop (crash, VM reclaim,
 *    network loss). The URL contains a secret token: keep it in the server
 *    `.env` only, never in Git.
 *
 * Log shipping: the app logs to stdout, so Docker logs can be forwarded to
 * Better Stack Logs with Vector/Logtail using `BETTERSTACK_SOURCE_TOKEN`
 * (see docs/deployment-oracle-cloud.md). No token is read by the app itself.
 */

const DEFAULT_INTERVAL_MS = 60_000;
const MIN_INTERVAL_MS = 15_000;
const PING_TIMEOUT_MS = 10_000;

export function betterStackHeartbeatConfig(env: NodeJS.ProcessEnv = process.env) {
  const url = env.BETTERSTACK_HEARTBEAT_URL?.trim();
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const rawInterval = Number(env.BETTERSTACK_HEARTBEAT_INTERVAL_MS);
  const intervalMs =
    Number.isFinite(rawInterval) && rawInterval >= MIN_INTERVAL_MS
      ? Math.floor(rawInterval)
      : DEFAULT_INTERVAL_MS;
  return { url: parsed.toString(), intervalMs };
}

async function ping(url: string): Promise<void> {
  try {
    await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      headers: { "user-agent": "medora-betterstack-heartbeat" },
    });
  } catch {
    // Monitoring must never break the app; a missed ping is exactly what
    // Better Stack alerts on.
  }
}

/** Starts the heartbeat loop if configured. Returns a stop function. */
export function startBetterStackHeartbeat(
  env: NodeJS.ProcessEnv = process.env,
): () => void {
  const config = betterStackHeartbeatConfig(env);
  if (!config) return () => {};
  console.log(
    `[betterstack] heartbeat enabled (every ${Math.round(config.intervalMs / 1000)}s)`,
  );
  void ping(config.url);
  const timer = setInterval(() => void ping(config.url), config.intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
