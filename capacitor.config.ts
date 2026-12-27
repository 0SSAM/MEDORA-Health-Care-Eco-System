import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.ossam.medora",
  appName: "MEDORA",
  webDir: "dist/public",
  server: {
    androidScheme: "https",
    // The MEDORA server address is configured in the app (login screen) or
    // baked in with VITE_MEDORA_SERVER_URL at build time. Cleartext is
    // allowed so a LAN/self-hosted http:// server also works; prefer https.
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
