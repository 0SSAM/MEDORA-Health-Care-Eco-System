import { trpc } from "@/lib/trpc";
import { UNAUTHED_ERR_MSG } from '@shared/const';
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, TRPCClientError } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import { startLogin } from "./const";
import "./index.css";
import "./medora-enterprise.css";
import { getSessionAuthHeader } from "./lib/sessionAuth";
import { apiUrl, getInternalSessionHeaders, getServerBaseUrl, isNativeApp } from "./lib/serverConfig";
import { installSafeGlobalDiagnostics, recordSafeUiDiagnostic } from "./lib/safeDiagnostics";

installSafeGlobalDiagnostics();

// Cloudflare preview is a static asset surface, not the production PWA.
// Clear stale service workers/caches from older preview builds so a cached
// shell can never mask a newly deployed application bundle.
if (window.location.hostname.endsWith(".workers.dev")) {
  void navigator.serviceWorker?.getRegistrations().then(registrations => {
    for (const registration of registrations) void registration.unregister();
  });
  void caches?.keys().then(keys => {
    for (const key of keys) void caches.delete(key);
  });
} else if (!isNativeApp() && "serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").then(registration => {
      // Update prompt: never swap the shell under a working session silently.
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) {
            const accept = window.confirm(
              "A new MEDORA version is ready. Reload now? / إصدار جديد من ميدورا جاهز. إعادة التحميل الآن؟"
            );
            if (accept) worker.postMessage({ type: "SKIP_WAITING" });
          }
        });
      });
      let reloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloading) return;
        reloading = true;
        window.location.reload();
      });
    }).catch(() => undefined);
  }, { once: true });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      retry: 1,
    },
    mutations: {
      retry: 0,
    },
  },
});

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;
  if (error.message !== UNAUTHED_ERR_MSG) return;
  // Public surfaces must never be yanked into a login redirect.
  if (window.location.pathname === "/" || window.location.pathname === "/login") return;
  startLogin();
};

const logClientApiError = (label: string, error: unknown) => {
  // Never emit API response bodies or user-provided messages in production logs.
  if (!import.meta.env.DEV) return;
  const trpcError = error instanceof TRPCClientError ? error : undefined;
  recordSafeUiDiagnostic("unhandled_ui_error", error, label);
  console.error(label, {
    code: trpcError?.data?.code ?? "UNKNOWN",
    httpStatus: trpcError?.data?.httpStatus ?? undefined,
  });
};

queryClient.getQueryCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    redirectToLoginIfUnauthorized(error);
    logClientApiError("[API Query Error]", error);
  }
});

queryClient.getMutationCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    redirectToLoginIfUnauthorized(error);
    logClientApiError("[API Mutation Error]", error);
  }
});

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: apiUrl("/api/trpc"),
      transformer: superjson,
      headers() {
        // Preview auto-login fallback: when the browser blocks iframe cookies
        // (Safari ITP / private browsing / WebView), forward the mirrored token.
        // The short-lived module cache avoids repeated sessionStorage reads while
        // preserving the regular OAuth cookie flow and server-side precedence.
        return { ...getSessionAuthHeader(), ...getInternalSessionHeaders() };
      },
      fetch(input, init) {
        // Resolve the server address at request time so changing it on the
        // login screen (packaged APK/desktop clients) takes effect without
        // rebuilding the tRPC client.
        const base = getServerBaseUrl();
        let target: RequestInfo | URL = input;
        if (base && typeof input === "string") {
          const url = new URL(input, window.location.origin);
          target = `${base}${url.pathname}${url.search}`;
        }
        return globalThis.fetch(target, {
          ...(init ?? {}),
          credentials: "include",
        });
      },
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>
);
