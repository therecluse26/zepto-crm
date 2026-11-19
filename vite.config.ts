import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The web app is a static bundle. `wrangler dev` serves it from dist/client next to the Worker.
// `pnpm dev:web` is an optional fast loop: Vite serves the UI and sends API calls to `wrangler dev`.
export default defineConfig({
  root: "src/web",
  publicDir: "../../public",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../../dist/client",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8787",
      "/ext": "http://localhost:8787",
    },
  },
});
