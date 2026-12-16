import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

import { loginAssets } from "./scripts/login-assets.mjs";

export default defineConfig({
  plugins: [react(), loginAssets()],
  build: {
    outDir: "dist",
    sourcemap: false,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:3000",
      "/ws": {
        target: "ws://127.0.0.1:3000",
        ws: true,
      },
    },
  },
});
