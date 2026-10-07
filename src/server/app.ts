import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { EventBus } from "./events.ts";
import type { FactoryConfig } from "./config.ts";
import { loadContract } from "../core/contract.ts";
import { planBacklog, readBacklog, type BacklogPlan, type PlannedIssue } from "../core/backlog.ts";
import type { Target } from "./config.ts";

export type ContractView = { state: "valid" } | { state: "missing" } | { state: "invalid"; errors: string[] };

export type TargetView = {
  name: string;
  path: string;
  reachable: boolean;
  /** Absent when the folder itself is not reachable. */
  contract?: ContractView;
};

export type IssueDetail = { issue: PlannedIssue; markdown: string };

/** The HTTP API. Kept free of listening/static concerns so tests can call it with app.request(). */
export function createApp(config: FactoryConfig, bus?: EventBus) {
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

  type Backlog = { ok: true; target: Target; plan: BacklogPlan } | { ok: false; status: 404 | 409; errors: string[] };

  /** Everything between a target name and a planned backlog, with the reason when there is none. */
  const backlogOf = (name: string): Backlog => {
    const target = config.targets.find((t) => t.name === name);
    if (!target) return { ok: false, status: 404, errors: [`no target named "${name}"`] };
    if (!existsSync(target.path)) return { ok: false, status: 409, errors: [`folder not found: ${target.path}`] };
    const s = loadContract(target.path);
    if (s.state === "missing") return { ok: false, status: 409, errors: [`no factory.config.json in ${target.path}`] };
    if (s.state === "invalid") return { ok: false, status: 409, errors: s.errors };
    const b = readBacklog(target.path, s.contract);
    if (!b.ok) return { ok: false, status: 409, errors: b.errors };
    return { ok: true, target, plan: planBacklog(b.issues, s.contract) };
  };

  app.get("/api/targets/:name/backlog", (c) => {
    const b = backlogOf(c.req.param("name"));
    return b.ok ? c.json(b.plan) : c.json({ errors: b.errors }, b.status);
  });

  // Only paths the backlog glob matched are served, so this cannot read arbitrary files.
  app.get("/api/targets/:name/issue", (c) => {
    const b = backlogOf(c.req.param("name"));
    if (!b.ok) return c.json({ errors: b.errors }, b.status);
    const path = c.req.query("path") ?? "";
    const issue = b.plan.issues.find((i) => i.path === path);
    if (!issue) return c.json({ errors: [`"${path}" is not an issue in ${b.target.name}'s backlog`] }, 404);
    const markdown = readFileSync(join(b.target.path, issue.path), "utf8");
    return c.json({ issue, markdown } satisfies IssueDetail);
  });

  // One stream for all live updates. A ping every 15 s keeps proxies from closing it.
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: string[] = [];
      let wake: (() => void) | undefined;
      let timer: NodeJS.Timeout | undefined;
      const unsubscribe = bus?.subscribe((e) => {
        queue.push(JSON.stringify(e));
        wake?.();
      });
      // Closing the stream must also clear the ping timer, or every closed tab leaves one behind.
      stream.onAbort(() => {
        unsubscribe?.();
        clearTimeout(timer);
        wake?.();
      });
      await stream.writeSSE({ event: "hello", data: "{}" });
      for (;;) {
        while (queue.length && !stream.aborted) await stream.writeSSE({ event: "factory", data: queue.shift()! });
        // The abort can land while a write is in flight; check before arming a new timer.
        if (stream.aborted) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, 15_000);
        });
        clearTimeout(timer);
        if (stream.aborted) break;
        if (!queue.length) await stream.writeSSE({ event: "ping", data: "{}" });
      }
    }),
  );

  return app;
}
