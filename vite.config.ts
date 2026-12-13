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
    // Libraries go in their own chunks. They change less often than the app, so a browser keeps them in
    // its cache after a deploy, and no chunk is over Vite's 500 kB warning limit.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 3 },
            { name: "radix", test: /node_modules[\\/](radix-ui|@radix-ui)[\\/]/, priority: 2 },
            { name: "vendor", test: /node_modules[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8787",
      "/ext": "http://localhost:8787",
    },
  },
});
