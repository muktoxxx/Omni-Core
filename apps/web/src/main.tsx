import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import { AppFrame, useSignOut } from "./app/App";
import { PlatformProvider, usePrefsTheme } from "./app/platform";
import { api, queryClient } from "./lib/api";
import { installSelectionGuard } from "./lib/selection";
import "./styles.css";
import { MiniApp } from "./tg/MiniApp";
import { Login } from "./web/Login";

function WebApp() {
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, refetchInterval: false });
  const signOut = useSignOut();
  usePrefsTheme(null, !!me.data?.authenticated);
  if (me.isLoading) return null;
  if (!me.data?.authenticated) return <Login onDone={() => void me.refetch()} />;
  return <AppFrame onSignOut={me.data.mode === "open" ? undefined : () => void signOut()} />;
}

// No text selection in the app UI (Android long-press selection blobs);
// fields, code and note bodies stay selectable. See lib/selection.ts.
installSelectionGuard();

// PWA: offline shell + push + "new version" prompt (web only; the Android
// app serves its own files — a SW there only serves stale shells).
const inNativeApp = !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
if (inNativeApp && "serviceWorker" in navigator) {
  void navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => void r.unregister())).catch(() => undefined);
} else if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("/sw.js?v=0.8.25").then((reg) => {
    reg.addEventListener("updatefound", () => {
      const worker = reg.installing;
      worker?.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          window.dispatchEvent(new CustomEvent("omnicore-update-ready", { detail: reg }));
        }
      });
    });
  }).catch(() => undefined);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/tg/*" element={<MiniApp />} />
          <Route
            path="/*"
            element={
              <PlatformProvider tg={null} base="">
                <WebApp />
              </PlatformProvider>
            }
          />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
