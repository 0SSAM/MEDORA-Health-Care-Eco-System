import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.ossam.medora",
  appName: "MEDORA",
  webDir: "dist/public",
  server: {
    androidScheme: "https",
    // The MEDORA server address is configured in the app (login screen) or
    // baked in with VITE_MEDORA_SERVER_URL at build time. HTTPS only:
    // cleartext is disabled (see network_security_config.xml).
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
