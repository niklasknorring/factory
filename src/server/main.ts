import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const root = resolve(import.meta.dirname, "../..");
const result = loadConfig(resolve(root, "factory.json"));
if (!result.ok) {
  console.error("factory.json is invalid:\n" + result.errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}
const config = result.config;
mkdirSync(config.dataDir, { recursive: true });

const app = createApp(config);
// Built UI, when present (npm start). In dev, Vite serves the UI and proxies /api here.
app.use("/*", serveStatic({ root: "ui/dist" }));

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`factory listening on http://${config.host}:${info.port}`);
});
