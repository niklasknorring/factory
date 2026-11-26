import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../src/server/app.ts";
import { EventBus } from "../src/server/events.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Runner, type RunnerDeps } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { FIX, gitOut, gitTarget } from "./helpers.ts";

// For tests about the API's plumbing; verification is tested in verify.test.ts.
const alwaysPasses: RunnerDeps["verify"] = async () => ({
  results: [{ name: "stub", passed: true, detail: "" }],
  envelope: { issue: ".scratch/beta/issues/01-first.md", outcome: "done", commit: null, filesChanged: [], checks: [], question: null },
});

function makeApp(env: Record<string, string> = {}, verify: RunnerDeps["verify"] = alwaysPasses) {
  delete process.env.FAKE_HANG;
  Object.assign(process.env, { FAKE_TRANSCRIPT: join(FIX, "streams/read-title.jsonl"), FAKE_EXIT: "0", FAKE_DELAY_MS: "0" }, env);
  const path = gitTarget();
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-api-")));
  const bus = new EventBus();
  const runner = new Runner({ trace, bus, verify, stopGraceMs: 300, executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]) });
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "fixture", path }] }, { bus, runner, trace });
  return { app, trace, path };
}


const json = { "content-type": "application/json" };
const start = (app: ReturnType<typeof makeApp>["app"], issue: string) =>
  app.request("/api/targets/fixture/runs", { method: "POST", headers: json, body: JSON.stringify({ issue }) });

async function waitForStatus(app: ReturnType<typeof makeApp>["app"], id: string, not = "running") {
  let view: any;
  for (let i = 0; i < 200; i++) {
    view = await (await app.request(`/api/runs/${id}`)).json();
    if (view.run.status !== not) return view;
    await sleep(20);
  }
  return view;
}

test("starting a run returns it; the run and its events can be read back by cursor", async () => {
  const { app } = makeApp();
  const res = await start(app, ".scratch/beta/issues/01-first.md");
  assert.equal(res.status, 201);
  const { run } = (await res.json()) as any;

  const view = await waitForStatus(app, run.id);
  assert.equal(view.run.status, "done");
  assert.deepEqual(view.phases.map((p: any) => p.name), ["preflight", "agent", "stop-hook", "verify"]);
  assert.deepEqual(view.gates.map((g: any) => [g.name, g.passed]), [["stub", true]]);

  const all = ((await (await app.request(`/api/runs/${run.id}/events`)).json()) as any).events;
  assert.equal(all.length, 8);
  const tail = ((await (await app.request(`/api/runs/${run.id}/events?after=${all[5].id}`)).json()) as any).events;
  assert.deepEqual(tail.map((e: any) => e.event.kind), ["text", "result"]);
});

test("refuses issues that can't run, unknown issues, and a second run on the same target", async () => {
  const { app } = makeApp({ FAKE_DELAY_MS: "30" });
  assert.equal((await start(app, ".scratch/alpha/issues/04-rename-entry.md")).status, 409, "blocked issue");
  assert.equal((await start(app, ".scratch/nope.md")).status, 404);
  const first = await start(app, ".scratch/beta/issues/01-first.md");
  assert.equal(first.status, 201);
  const second = await start(app, ".scratch/alpha/issues/01-annotation-anchor.md");
  assert.equal(second.status, 409);
  assert.match(((await second.json()) as any).errors[0], /already active/);

  const targets = (await (await app.request("/api/targets")).json()) as any[];
  assert.equal(targets[0].activeRun.issue, ".scratch/beta/issues/01-first.md");
  // Let the run finish before the next test changes the fake's environment.
  await waitForStatus(app, ((await first.json()) as any).run.id);
});

test("a dirty tree is refused with the file list, and the refusal is in the history", async () => {
  const { app, path } = makeApp();
  writeFileSync(join(path, "scratch-notes.md"), "x");
  const res = await start(app, ".scratch/beta/issues/01-first.md");
  assert.equal(res.status, 409);
  const body = (await res.json()) as any;
  assert.deepEqual(body.dirty, ["scratch-notes.md"]);
  assert.match(body.errors[0], /uncommitted/);
  assert.equal(body.run.status, "failed");
  const view = (await (await app.request(`/api/runs/${body.run.id}`)).json()) as any;
  assert.deepEqual(view.phases.map((p: any) => [p.name, p.status]), [["preflight", "failed"]]);
});

test("stop ends a running run as aborted with a clean tree; stopping again is refused", async () => {
  const { app, path } = makeApp({ FAKE_HANG: "1" });
  const { run } = ((await (await start(app, ".scratch/beta/issues/01-first.md")).json()) as any);
  await sleep(300);
  const stop = await app.request(`/api/runs/${run.id}/stop`, { method: "POST", headers: json, body: "{}" });
  assert.equal(stop.status, 202);
  const view = await waitForStatus(app, run.id);
  assert.equal(view.run.status, "aborted");
  assert.equal(view.run.stash, `factory/${run.id}`);
  assert.equal(gitOut(path, "status", "--porcelain"), "");
  const again = await app.request(`/api/runs/${run.id}/stop`, { method: "POST", headers: json, body: "{}" });
  assert.equal(again.status, 409);
});

test("unknown run ids are 404", async () => {
  const { app } = makeApp();
  assert.equal((await app.request("/api/runs/nope")).status, 404);
  assert.equal((await app.request("/api/runs/nope/events")).status, 404);
});

test("runs left open by a previous process are closed as interrupted", () => {
  const { trace } = makeApp();
  trace.createRun({ id: "r1", target: "fixture", issue: "x", loop: "issue", prompt: "p", sessionId: "s" });
  trace.startPhase("r1", "agent");
  assert.equal(trace.closeInterrupted(), 1);
  const r = trace.getRun("r1")!;
  assert.equal(r.status, "failed");
  assert.match(r.error!, /interrupted/);
  assert.equal(trace.phases("r1")[0]!.status, "failed");
});

test("allow: adds the pattern, commits only the contract, and is idempotent", async () => {
  const { app, path } = makeApp();
  const allow = (pattern: string, loop = "issue") =>
    app.request("/api/targets/fixture/allow", { method: "POST", headers: json, body: JSON.stringify({ pattern, loop }) });

  const before = gitOut(path, "rev-parse", "HEAD");
  const r = await allow("Bash(npx eslint *)");
  assert.equal(r.status, 200);
  const body = (await r.json()) as any;
  assert.equal(body.changed, true);
  assert.equal(gitOut(path, "rev-parse", "HEAD~1"), before);
  assert.deepEqual(gitOut(path, "show", "--name-only", "--format=%s", "HEAD").split("\n").filter(Boolean), [
    "chore(factory): allow Bash(npx eslint *) in issue runs",
    "factory.config.json",
  ]);
  assert.equal(gitOut(path, "status", "--porcelain"), "");
  const tools = (await (await app.request("/api/targets/fixture/loops/issue/tools")).json()) as any;
  assert.deepEqual(tools.allowedTools, ["Bash(npx eslint *)"]);

  const again = (await (await allow("Bash(npx eslint *)")).json()) as any;
  assert.equal(again.changed, false);
  assert.equal(gitOut(path, "rev-list", "--count", "HEAD"), "2", "no second commit");
});

test("allow: after switching agents, updates only the selected profile", async () => {
  const { app, path } = makeApp();
  const switchAgent = await app.request("/api/targets/fixture/agent", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ agent: "copilot", profile: { model: "gpt-4.1", disallowedTools: ["shell(git push)"] } }),
  });
  assert.equal(switchAgent.status, 200);
  const before = JSON.parse(readFileSync(join(path, "factory.config.json"), "utf8"));
  const allow = (pattern: string) =>
    app.request("/api/targets/fixture/allow", { method: "POST", headers: json, body: JSON.stringify({ pattern, loop: "issue" }) });
  const response = await allow("write");
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const updated = JSON.parse(readFileSync(join(path, "factory.config.json"), "utf8"));
  assert.deepEqual(updated.loops.issue.agentProfiles.claude, before.loops.issue.agentProfiles.claude);
  assert.deepEqual(updated.loops.issue.agentProfiles.copilot, { model: "gpt-4.1", disallowedTools: ["shell(git push)"], allowedTools: ["write"] });
  assert.equal("allowedTools" in updated.loops.issue, false);
  assert.equal(gitOut(path, "status", "--porcelain"), "");
  const tools = await (await app.request("/api/targets/fixture/loops/issue/tools")).json() as { allowedTools: string[] };
  assert.deepEqual(tools.allowedTools, ["write"]);
  const head = gitOut(path, "rev-parse", "HEAD");
  assert.equal(((await (await allow("write")).json()) as { changed: boolean }).changed, false);
  assert.equal(gitOut(path, "rev-parse", "HEAD"), head);
  const denied = await allow("shell(git push)");
  assert.equal(denied.status, 409);
  assert.match(((await denied.json()) as { errors: string[] }).errors[0]!, /disallowedTools on purpose/);
  assert.equal(gitOut(path, "rev-parse", "HEAD"), head);
  const argsFile = join(mkdtempSync(join(tmpdir(), "factory-allow-")), "args.json");
  const previous = process.env.FAKE_ARGS_FILE;
  process.env.FAKE_ARGS_FILE = argsFile;
  try {
    const started = await start(app, ".scratch/beta/issues/01-first.md");
    assert.equal(started.status, 201);
    await waitForStatus(app, ((await started.json()) as { run: { id: string } }).run.id);
    const argv = (JSON.parse(readFileSync(argsFile, "utf8")) as { argv: string[] }).argv;
    assert.ok(argv.includes("--allow-tool=write"), "the next run receives the newly allowed permission");
    assert.ok(argv.includes("--deny-tool=shell(git push)"));
  } finally {
    if (previous === undefined) delete process.env.FAKE_ARGS_FILE;
    else process.env.FAKE_ARGS_FILE = previous;
  }
});

test("allow: refuses while the owner has uncommitted contract edits, and junk patterns", async () => {
  const { app, path } = makeApp();
  const allow = (pattern: string) =>
    app.request("/api/targets/fixture/allow", { method: "POST", headers: json, body: JSON.stringify({ pattern, loop: "issue" }) });
  assert.equal((await allow("rm -rf /")).status, 409);
  writeFileSync(join(path, "factory.config.json"), readFileSync(join(path, "factory.config.json"), "utf8") + "\n");
  const r = await allow("Bash(npx eslint *)");
  assert.equal(r.status, 409);
  assert.match(((await r.json()) as any).errors[0], /uncommitted changes/);
});

test("allow: refused while a run is active on the target", async () => {
  const { app } = makeApp({ FAKE_DELAY_MS: "40" });
  const run = ((await (await start(app, ".scratch/beta/issues/01-first.md")).json()) as any).run;
  const r = await app.request("/api/targets/fixture/allow", { method: "POST", headers: json, body: JSON.stringify({ pattern: "Bash(ls *)", loop: "issue" }) });
  assert.equal(r.status, 409);
  assert.match(((await r.json()) as any).errors[0], /a run is active/);
  await waitForStatus(app, run.id);
});

test("history: newest first, filtered by issue, with correction counts and a limit", async () => {
  const { app, trace } = makeApp();
  let t = Date.parse("2026-10-07T08:00:00Z");
  const seed = (id: string, issue: string, status: "done" | "escalated" | "failed", corrections = 0) => {
    trace.createRun({ id, target: "fixture", issue, loop: "issue", prompt: "p", sessionId: id });
    // Spread start times out; createRun stamps "now".
    trace.db.prepare(`UPDATE runs SET started_at = ? WHERE id = ?`).run(new Date((t += 60_000)).toISOString(), id);
    for (let i = 0; i < corrections; i++) trace.startPhase(id, "correct");
    trace.finishRun(id, { status, usage: { amount: 0.5, unit: "usd" }, turns: 3 });
  };
  seed("a", ".scratch/beta/issues/01-first.md", "failed");
  seed("b", ".scratch/alpha/issues/01-annotation-anchor.md", "done");
  seed("c", ".scratch/beta/issues/01-first.md", "escalated", 1);

  const all = (await (await app.request("/api/targets/fixture/runs")).json()) as any[];
  assert.deepEqual(all.map((r) => r.id), ["c", "b", "a"]);
  assert.equal(all[0].corrections, 1);
  assert.equal(all[1].corrections, 0);

  const one = (await (await app.request(`/api/targets/fixture/runs?issue=${encodeURIComponent(".scratch/beta/issues/01-first.md")}`)).json()) as any[];
  assert.deepEqual(one.map((r) => [r.id, r.status]), [["c", "escalated"], ["a", "failed"]]);

  const limited = (await (await app.request("/api/targets/fixture/runs?limit=1")).json()) as any[];
  assert.deepEqual(limited.map((r) => r.id), ["c"]);
  assert.equal((await app.request("/api/targets/nope/runs")).status, 404);
});
