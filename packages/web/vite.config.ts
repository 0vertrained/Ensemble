import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// "static" builds one self-contained page that replays recorded runs with no
// server behind it. The default build is the app the local server serves.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "static" ? [viteSingleFile()] : [])],
  build: {
    outDir: mode === "static" ? "dist-static" : "dist",
    assetsInlineLimit: mode === "static" ? 100_000_000 : 4096,
    chunkSizeWarningLimit: 4000,
  },
  server: { proxy: { "/api": "http://localhost:4317" } },
}));
