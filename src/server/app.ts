import { existsSync } from "node:fs";
import { Hono } from "hono";
import type { FactoryConfig } from "./config.ts";

/** The HTTP API. Kept free of listening/static concerns so tests can call it with app.request(). */
export function createApp(config: FactoryConfig) {
  const app = new Hono();

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/targets", (c) =>
    c.json(
      config.targets.map((t) => ({
        name: t.name,
        path: t.path,
        reachable: existsSync(t.path),
      })),
    ),
  );

  return app;
}
