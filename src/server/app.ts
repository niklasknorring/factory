import { existsSync } from "node:fs";
import { Hono } from "hono";
import type { FactoryConfig } from "./config.ts";
import { loadContract } from "../core/contract.ts";
import { planBacklog, readBacklog } from "../core/backlog.ts";

export type ContractView = { state: "valid" } | { state: "missing" } | { state: "invalid"; errors: string[] };

export type TargetView = {
  name: string;
  path: string;
  reachable: boolean;
  /** Absent when the folder itself is not reachable. */
  contract?: ContractView;
};

/** The HTTP API. Kept free of listening/static concerns so tests can call it with app.request(). */
export function createApp(config: FactoryConfig) {
  const app = new Hono();

  app.get("/api/health", (c) => c.json({ ok: true }));

  // Read on every request: the contract lives in another repo and may change at any time.
  app.get("/api/targets", (c) =>
    c.json(
      config.targets.map((t): TargetView => {
        const reachable = existsSync(t.path);
        if (!reachable) return { name: t.name, path: t.path, reachable };
        const s = loadContract(t.path);
        const contract: ContractView = s.state === "invalid" ? { state: "invalid", errors: s.errors } : { state: s.state };
        return { name: t.name, path: t.path, reachable, contract };
      }),
    ),
  );

  app.get("/api/targets/:name/backlog", (c) => {
    const target = config.targets.find((t) => t.name === c.req.param("name"));
    if (!target) return c.json({ errors: [`no target named "${c.req.param("name")}"`] }, 404);
    if (!existsSync(target.path)) return c.json({ errors: [`folder not found: ${target.path}`] }, 409);
    const s = loadContract(target.path);
    if (s.state === "missing") return c.json({ errors: [`no factory.config.json in ${target.path}`] }, 409);
    if (s.state === "invalid") return c.json({ errors: s.errors }, 409);
    const b = readBacklog(target.path, s.contract);
    if (!b.ok) return c.json({ errors: b.errors }, 409);
    return c.json(planBacklog(b.issues, s.contract));
  });

  return app;
}
