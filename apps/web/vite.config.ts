import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist", sourcemap: false, assetsDir: "assets", assetsInlineLimit: 0, // CSP: font-src/img-src self, no data: URIs
    rollupOptions: {
      output: {
        // Stable vendor chunks: app-code releases don't bust the big caches,
        // and heavy route-only deps (d3, dnd-kit) stay out of first load.
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/](react|react-dom|react-router|scheduler)[\\/]/.test(id)) return "vendor-react";
          if (id.includes("@tanstack")) return "vendor-query";
          if (id.includes("lucide-react")) return "vendor-icons";
          // d3-force/@dnd-kit deliberately unchunked: a manual chunk here
          // gets modulepreloaded with the entry, defeating the lazy routes.
          if (id.includes("@capacitor")) return "vendor-native";
          return undefined;
        },
      },
    },
  },
  // `npm run dev -w @omnicore/web` proxies the API to a locally running server.
  server: { proxy: { "/api": "http://127.0.0.1:3000", "/health": "http://127.0.0.1:3000" } },
});
