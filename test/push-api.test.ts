import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../src/server/app.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Runner as RealRunner, type RunnerDeps } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { parseContract } from "../src/core/contract.ts";
import type { Runner } from "../src/driver/runner.ts";
import { FIX, gitOut, gitTarget } from "./helpers.ts";

const json = { "content-type": "application/json" };
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A target whose contract opts in to pushing, with a bare remote and a second clone acting as CI. */
function setup(o: { gate?: string; push?: boolean; active?: boolean } = {}) {
  const path = gitTarget();
  const file = join(path, "factory.config.json");
  const c = JSON.parse(readFileSync(file, "utf8"));
  if (o.push !== false) c.push = { remote: "origin", ...(o.gate ? { gate: o.gate } : {}) };
  writeFileSync(file, JSON.stringify(c, null, 2));
  g(path, "commit", "-q", "--allow-empty", "-am", "opt in to pushing");

  const remote = realpathSync(mkdtempSync(join(tmpdir(), "factory-remote-")));
  g(remote, "init", "-q", "--bare", "-b", "main");
  g(path, "remote", "add", "origin", remote);
  g(path, "push", "-q", "origin", "main");
  const ci = realpathSync(mkdtempSync(join(tmpdir(), "factory-ci-")));
  g(ci, "clone", "-q", remote, ".");
  g(ci, "config", "user.name", "ci");
  g(ci, "config", "user.email", "ci@example.invalid");

  const runner = { isActive: () => !!o.active } as unknown as Runner;
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: mkdtempSync(join(tmpdir(), "factory-push-")), targets: [{ name: "t", path }] }, { runner });
  const state = async (fetch = true) => (await (await app.request(`/api/targets/t/push${fetch ? "?fetch=1" : ""}`)).json()) as any;
  const push = async (head?: string) => {
    const r = await app.request("/api/targets/t/push", { method: "POST", headers: json, body: JSON.stringify({ head: head ?? (await state(false)).head }) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const commitHere = (name: string, text: string, where = path) => {
    writeFileSync(join(where, name), text);
    g(where, "add", name);
    g(where, "commit", "-qm", `add ${name}`);
  };
  const ciCommit = (name: string, text: string) => {
    commitHere(name, text, ci);
    g(ci, "push", "-q", "origin", "main");
  };
  const remoteLog = () => g(remote, "log", "--format=%s", "main").split("\n");
  return { app, path, remote, state, push, commitHere, ciCommit, remoteLog };
}

test("contract: push is optional; remote must be a name", () => {
  const base = JSON.parse(readFileSync(join(FIX, "target/factory.config.json"), "utf8"));
  assert.equal((parseContract(JSON.stringify(base)) as any).contract.push, undefined);
  assert.deepEqual((parseContract(JSON.stringify({ ...base, push: { remote: "origin", gate: "npm run gate" } })) as any).contract.push, {
    remote: "origin",
    gate: "npm run gate",
  });
  assert.match((parseContract(JSON.stringify({ ...base, push: { remote: "--mirror" } })) as any).errors.join(), /remote name/);
  assert.match((parseContract(JSON.stringify({ ...base, push: { remote: "origin", gate: 3 } })) as any).errors.join(), /push.gate/);
});

test("up to date, then ahead, then pushed", async () => {
  const t = setup();
  const s0 = await t.state();
  assert.deepEqual([s0.ahead, s0.behind, s0.dirty, s0.fetchError], [[], [], [], null]);

  t.commitHere("a.txt", "a");
  const s1 = await t.state();
  assert.equal(s1.ahead.length, 1);
  assert.match(s1.ahead[0], /add a\.txt$/);

  const r = await t.push();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.steps.map((s: any) => [s.name, s.ok]), [["fetch", true], ["push", true]]);
  assert.equal(t.remoteLog()[0], "add a.txt");
  assert.deepEqual((await t.state()).ahead, []);
  assert.equal((await t.state(false)).last.ok, true);
});

test("behind and ahead: rebased onto the remote, gated, then pushed", async () => {
  const t = setup({ gate: "test -f ci.txt && test -f mine.txt" });
  t.ciCommit("ci.txt", "settled");
  t.commitHere("mine.txt", "work");
  const s = await t.state();
  assert.equal(s.behind.length, 1);
  assert.equal(s.ahead.length, 1);

  const r = await t.push();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.steps.map((x: any) => [x.name, x.ok]), [["fetch", true], ["rebase", true], ["gate", true], ["push", true]]);
  assert.deepEqual(t.remoteLog().slice(0, 2), ["add mine.txt", "add ci.txt"], "linear: ours on top of CI's");
  assert.equal(gitOut(t.path, "status", "--porcelain"), "");
});

test("a conflict aborts the rebase; nothing is pushed and the tree is clean", async () => {
  const t = setup();
  t.ciCommit("same.txt", "theirs");
  t.commitHere("same.txt", "ours");
  const before = (await t.state()).head;
  const r = await t.push();
  assert.equal(r.status, 409);
  const rebase = r.body.steps.find((x: any) => x.name === "rebase");
  assert.equal(rebase.ok, false);
  assert.match(rebase.detail, /conflict with yours in same\.txt/);
  assert.equal(t.remoteLog()[0], "add same.txt");
  assert.equal(g(t.remote, "show", "main:same.txt"), "theirs");
  assert.equal(gitOut(t.path, "status", "--porcelain"), "");
  assert.equal(gitOut(t.path, "rev-parse", "HEAD"), before, "the rebase was undone");
});

test("a red gate pushes nothing", async () => {
  const t = setup({ gate: "echo broken; exit 3" });
  t.commitHere("a.txt", "a");
  const r = await t.push();
  assert.equal(r.status, 409);
  const gate = r.body.steps.at(-1);
  assert.equal(gate.name, "gate");
  assert.match(gate.detail, /exited with 3[\s\S]*broken/);
  assert.equal(t.remoteLog()[0], "opt in to pushing");
});

test("refused: during a run, on a stale head, with uncommitted files, and without opting in", async () => {
  const busy = setup({ active: true });
  busy.commitHere("a.txt", "a");
  assert.equal((await busy.push()).status, 409);

  const t = setup();
  t.commitHere("a.txt", "a");
  const stale = await t.push("0000000000000000000000000000000000000000");
  assert.equal(stale.status, 409);
  assert.match(stale.body.errors.join(), /new commits arrived/);

  writeFileSync(join(t.path, "scratch.txt"), "x");
  const dirty = await t.push();
  assert.match(dirty.body.errors.join(), /uncommitted/);
  assert.equal(t.remoteLog()[0], "opt in to pushing");

  const off = setup({ push: false });
  assert.equal((await off.app.request("/api/targets/t/push")).status, 404);
  const targets = (await (await off.app.request("/api/targets")).json()) as any[];
  assert.equal(targets[0].pushable, undefined);
  assert.equal(((await (await t.app.request("/api/targets")).json()) as any[])[0].pushable, true);
});

test("commit these: only the listed files, with the owner's message", async () => {
  const t = setup();
  writeFileSync(join(t.path, "a.txt"), "a");
  writeFileSync(join(t.path, "b.txt"), "b");
  const shown = (await t.state(false)).dirty;
  assert.deepEqual(shown.sort(), ["a.txt", "b.txt"]);
  const commit = (files: string[]) =>
    t.app.request("/api/targets/t/push/commit", { method: "POST", headers: json, body: JSON.stringify({ files, message: "Add the workspace files" }) });
  assert.equal((await commit(["a.txt"])).status, 200);
  assert.equal(gitOut(t.path, "log", "-1", "--format=%s"), "Add the workspace files");
  assert.equal(gitOut(t.path, "show", "--name-only", "--format=", "HEAD"), "a.txt");
  assert.deepEqual((await t.state(false)).dirty, ["b.txt"]);
  assert.equal((await commit(["a.txt"])).status, 409, "a file that no longer has changes is refused");
});

/** setup() plus a real runner on the fake agent; `outcome` is what verification says about the run. */
function withRunner(outcome: "done" | "failed") {
  const t = setup();
  Object.assign(process.env, { FAKE_TRANSCRIPT: join(FIX, "streams/read-title.jsonl"), FAKE_EXIT: "0", FAKE_DELAY_MS: "0" });
  const verify: RunnerDeps["verify"] = async () => ({
    results: [{ name: "stub", passed: outcome === "done", detail: "" }],
    envelope: { issue: ".scratch/beta/issues/01-first.md", outcome: "done", commit: null, filesChanged: [], checks: [], question: null },
  });
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-api-")));
  const runner = new RealRunner({ trace, verify, stopGraceMs: 300, executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]) });
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: mkdtempSync(join(tmpdir(), "factory-data-")), targets: [{ name: "t", path: t.path }] }, { runner, trace });
  const run = async (body: object, expectPush = false) => {
    const r = await app.request("/api/targets/t/runs", { method: "POST", headers: json, body: JSON.stringify({ issue: ".scratch/beta/issues/01-first.md", ...body }) });
    const { run } = (await r.json()) as any;
    assert.equal(r.status, 201);
    for (let i = 0; i < 200 && trace.getRun(run.id)!.status === "running"; i++) await sleep(20);
    // The push follows the run, after a few git calls: when one is expected wait for its result;
    // otherwise give it time to (wrongly) start, then wait until the target is free again.
    const view = async () => (await (await t.app.request("/api/targets/t/push")).json()) as any;
    if (expectPush) for (let i = 0; i < 250 && ((await view()).last === null || (await view()).pushing); i++) await sleep(20);
    else {
      await sleep(400);
      for (let i = 0; i < 200 && (await view()).pushing; i++) await sleep(20);
    }
    return trace.getRun(run.id)!.status;
  };
  return { ...t, run, pushApp: app };
}

test("push when done: a successful run pushes the target's commits", async () => {
  const t = withRunner("done");
  t.commitHere("a.txt", "a");
  assert.equal(await t.run({ pushWhenDone: true }, true), "done");
  assert.equal(t.remoteLog()[0], "add a.txt");
});

test("push when done: off by default and when false", async () => {
  const t = withRunner("done");
  t.commitHere("a.txt", "a");
  assert.equal(await t.run({}), "done");
  assert.equal(await t.run({ pushWhenDone: false }), "done");
  assert.notEqual(t.remoteLog()[0], "add a.txt");
});

test("push when done: a run that does not end done pushes nothing", async () => {
  const t = withRunner("failed");
  t.commitHere("a.txt", "a");
  assert.notEqual(await t.run({ pushWhenDone: true }), "done");
  assert.notEqual(t.remoteLog()[0], "add a.txt");
});

test("push when done must be a boolean", async () => {
  const t = withRunner("done");
  const r = await t.pushApp.request("/api/targets/t/runs", { method: "POST", headers: json, body: JSON.stringify({ issue: ".scratch/beta/issues/01-first.md", pushWhenDone: "yes" }) });
  assert.equal(r.status, 400);
});

const setAuto = (t: { pushApp: { request: Function } }, on: unknown) =>
  t.pushApp.request("/api/targets/t/push/auto", { method: "PUT", headers: json, body: JSON.stringify({ on }) });

test("auto-push setting: off until switched on, then every run pushes without a request flag", async () => {
  const t = withRunner("done");
  assert.deepEqual(await (await t.pushApp.request("/api/targets/t/push/auto")).json(), { on: false });
  t.commitHere("a.txt", "a");
  assert.equal(await t.run({}), "done");
  assert.notEqual(t.remoteLog()[0], "add a.txt");

  assert.equal((await setAuto(t, true)).status, 200);
  assert.deepEqual(await (await t.pushApp.request("/api/targets/t/push/auto")).json(), { on: true });
  assert.equal(await t.run({}, true), "done");
  assert.equal(t.remoteLog()[0], "add a.txt");
});

test("auto-push setting: an explicit pushWhenDone:false still wins for that run", async () => {
  const t = withRunner("done");
  await setAuto(t, true);
  t.commitHere("a.txt", "a");
  assert.equal(await t.run({ pushWhenDone: false }), "done");
  assert.notEqual(t.remoteLog()[0], "add a.txt");
});

test("auto-push setting: must be a boolean, and only for targets that can push", async () => {
  const t = withRunner("done");
  assert.equal((await setAuto(t, "yes")).status, 400);
  const plain = setup({ push: false });
  const r = await plain.app.request("/api/targets/t/push/auto", { method: "PUT", headers: json, body: JSON.stringify({ on: true }) });
  assert.equal(r.status, 404);
});
