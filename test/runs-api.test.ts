import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../src/server/app.ts";
import { EventBus } from "../src/server/events.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Runner } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";

const FIX = join(import.meta.dirname, "fixtures");
process.env.FAKE_TRANSCRIPT = join(FIX, "streams/read-title.jsonl");
process.env.FAKE_EXIT = "0";

function makeApp(delayMs: string) {
  process.env.FAKE_DELAY_MS = delayMs;
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-api-")));
  const bus = new EventBus();
  const runner = new Runner({ trace, bus, executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]) });
  const app = createApp(
    { host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "fixture", path: join(FIX, "target") }] },
    { bus, runner, trace },
  );
  return { app, trace };
}

const start = (app: ReturnType<typeof makeApp>["app"], issue: string) =>
  app.request("/api/targets/fixture/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ issue }),
  });

test("starting a run returns it; the run and its events can be read back by cursor", async () => {
  const { app } = makeApp("0");
  const res = await start(app, ".scratch/beta/issues/01-first.md");
  assert.equal(res.status, 201);
  const { run } = (await res.json()) as any;
  assert.equal(run.status, "running");

  let view: any;
  for (let i = 0; i < 100; i++) {
    view = await (await app.request(`/api/runs/${run.id}`)).json();
    if (view.run.status !== "running") break;
    await sleep(20);
  }
  assert.equal(view.run.status, "done");
  assert.deepEqual(view.phases.map((p: any) => p.name), ["agent"]);

  const all = ((await (await app.request(`/api/runs/${run.id}/events`)).json()) as any).events;
  assert.equal(all.length, 8);
  const tail = ((await (await app.request(`/api/runs/${run.id}/events?after=${all[5].id}`)).json()) as any).events;
  assert.deepEqual(tail.map((e: any) => e.event.kind), ["text", "result"]);
});

test("refuses issues that can't run, unknown issues, and a second run on the same target", async () => {
  const { app } = makeApp("30");
  assert.equal((await start(app, ".scratch/alpha/issues/04-rename-entry.md")).status, 409, "blocked issue");
  assert.equal((await start(app, ".scratch/nope.md")).status, 404);
  assert.equal((await start(app, ".scratch/beta/issues/01-first.md")).status, 201);
  const second = await start(app, ".scratch/alpha/issues/01-annotation-anchor.md");
  assert.equal(second.status, 409);
  assert.match(((await second.json()) as any).errors[0], /already active/);

  const targets = (await (await app.request("/api/targets")).json()) as any[];
  assert.equal(targets[0].activeRun.issue, ".scratch/beta/issues/01-first.md");
});

test("unknown run ids are 404", async () => {
  const { app } = makeApp("0");
  assert.equal((await app.request("/api/runs/nope")).status, 404);
  assert.equal((await app.request("/api/runs/nope/events")).status, 404);
});

test("runs left open by a previous process are closed as interrupted", () => {
  const { trace } = makeApp("0");
  trace.createRun({ id: "r1", target: "fixture", issue: "x", loop: "issue", prompt: "p", sessionId: "s" });
  trace.startPhase("r1", "agent");
  assert.equal(trace.closeInterrupted(), 1);
  const r = trace.getRun("r1")!;
  assert.equal(r.status, "failed");
  assert.match(r.error!, /interrupted/);
  assert.equal(trace.phases("r1")[0]!.status, "failed");
});
