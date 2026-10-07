import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The UI dev server proxies /api to the factory server. Both stay on loopback.
export default defineConfig({
  root: "ui",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4701,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:4700" },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
