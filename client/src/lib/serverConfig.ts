/**
 * Server address configuration for packaged clients (Android APK / desktop).
 *
 * The web build served by the MEDORA server itself uses same-origin relative
 * API paths. Packaged clients run from a local origin (Capacitor
 * https://localhost, Electron file/app origin), so they need an explicit
 * server base URL. Resolution order:
 *   1. URL saved on the login screen (localStorage "medora.serverUrl")
 *   2. Build-time VITE_MEDORA_SERVER_URL
 *   3. DEFAULT_PACKAGED_SERVER_URL for packaged clients (APK / desktop)
 *   4. Same origin (empty base) for the regular web deployment
 */

export const DEFAULT_PACKAGED_SERVER_URL = "https://medora-health-care-eco-system.onrender.com";

const SERVER_URL_KEY = "medora.serverUrl";
const INTERNAL_SESSION_KEY = "medora.internalSessionToken";

export function normalizeServerUrl(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin + (url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, ""));
  } catch {
    return "";
  }
}

export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(capacitor?.isNativePlatform?.()) || window.location.protocol === "capacitor:";
}

export function isPackagedClient(): boolean {
  if (typeof window === "undefined") return false;
  return isNativeApp() || /electron/i.test(window.navigator?.userAgent ?? "");
}

/** Pure resolution order, exported for tests. */
export function resolveServerBaseUrl(saved: string | null | undefined, buildTime: string | null | undefined, packaged: boolean): string {
  return normalizeServerUrl(saved)
    || normalizeServerUrl(buildTime)
    || (packaged ? DEFAULT_PACKAGED_SERVER_URL : "");
}

/** Client build version, kept in step with package.json / APK / desktop. */
export const MEDORA_CLIENT_VERSION = "1.6.0";

export function isLoopbackOrigin(origin: string | null | undefined): boolean {
  try {
    const host = new URL(origin ?? "").hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch { return false; }
}

/**
 * Version handshake: packaged clients compare their build with the server
 * /api/health version. Same major.minor = compatible; anything else should
 * warn the user to update one side (never silently mix old client/new API).
 */
export function versionHandshake(clientVersion: string, serverVersion: string | null | undefined):
  { compatible: boolean; clientVersion: string; serverVersion: string | null } {
  const parse = (v: string) => v.trim().replace(/^v/, "").split(".").slice(0, 2).join(".");
  const server = serverVersion ? parse(serverVersion) : null;
  return { compatible: server !== null && server === parse(clientVersion), clientVersion, serverVersion: server };
}

export async function checkServerVersion(fetchFn: typeof fetch = fetch) {
  try {
    const res = await fetchFn(apiUrl("/api/health"), { headers: { "x-medora-client-version": MEDORA_CLIENT_VERSION } });
    if (!res.ok) return versionHandshake(MEDORA_CLIENT_VERSION, null);
    const body = (await res.json()) as { version?: string };
    return versionHandshake(MEDORA_CLIENT_VERSION, body.version);
  } catch {
    return versionHandshake(MEDORA_CLIENT_VERSION, null);
  }
}

export function getServerBaseUrl(): string {
  // Desktop local mode serves the UI from http://127.0.0.1:<port>: the API
  // is same-origin there and must never be redirected to the central server.
  if (typeof window !== "undefined" && isLoopbackOrigin(window.location.origin)
      && /electron/i.test(window.navigator?.userAgent ?? "")) {
    return "";
  }
  let saved: string | null = null;
  if (typeof window !== "undefined") {
    try {
      saved = window.localStorage.getItem(SERVER_URL_KEY);
    } catch {
      // Storage can be unavailable in some WebViews; fall through.
    }
  }
  return resolveServerBaseUrl(saved, import.meta.env.VITE_MEDORA_SERVER_URL as string | undefined, isPackagedClient());
}

export function setServerBaseUrl(value: string): string {
  const normalized = normalizeServerUrl(value);
  try {
    if (normalized) window.localStorage.setItem(SERVER_URL_KEY, normalized);
    else window.localStorage.removeItem(SERVER_URL_KEY);
  } catch {
    // Ignore storage failures; the in-memory value still applies this session.
  }
  return normalized;
}

export function apiUrl(path: string): string {
  return `${getServerBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

export function storeInternalSessionToken(token: string | null | undefined): void {
  try {
    if (token) window.localStorage.setItem(INTERNAL_SESSION_KEY, token);
    else window.localStorage.removeItem(INTERNAL_SESSION_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function getInternalSessionHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (isNativeApp() || getServerBaseUrl()) headers["x-medora-client"] = "mobile";
  headers["x-medora-client-version"] = MEDORA_CLIENT_VERSION;
  try {
    const token = typeof window !== "undefined" ? window.localStorage.getItem(INTERNAL_SESSION_KEY) : null;
    if (token) headers["x-medora-internal-session"] = token;
  } catch {
    // Ignore storage failures.
  }
  return headers;
}
