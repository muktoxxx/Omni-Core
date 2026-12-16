import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Android app shell around the same web app. The app talks to YOUR OmniCore server:
 * on first launch enter the server address (https://… tunnel/domain, or http://<lan-ip>:3000
 * at home) and the web password. Nothing is baked into the APK, so one APK works for anyone.
 */
const config: CapacitorConfig = {
  appId: "app.omnicore.mobile",
  appName: "OmniCore",
  webDir: "dist",
  plugins: {
    LocalNotifications: {
      // White-on-transparent mark; without this Android shows a generic
      // system info icon in the status bar.
      smallIcon: "ic_stat_omnicore",
      iconColor: "#C6A15B",
    },
  },
  server: {
    // https://localhost origin; the server allows this origin in CORS (apps/server/src/http.ts).
    androidScheme: "https",
    // Allow http:// LAN servers (home network). HTTPS is still recommended via tunnel/domain.
    cleartext: true,
  },
};

export default config;
