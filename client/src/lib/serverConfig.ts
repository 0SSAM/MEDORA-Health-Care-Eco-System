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

export function getServerBaseUrl(): string {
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
  try {
    const token = typeof window !== "undefined" ? window.localStorage.getItem(INTERNAL_SESSION_KEY) : null;
    if (token) headers["x-medora-internal-session"] = token;
  } catch {
    // Ignore storage failures.
  }
  return headers;
}
