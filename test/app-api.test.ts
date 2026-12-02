import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { AppRunner } from "../src/driver/app-runner.ts";
import { parseContract } from "../src/core/contract.ts";
import { EventBus } from "../src/server/events.ts";
import type { Runner } from "../src/driver/runner.ts";
import { devCommandOf } from "../src/onboard/detect.ts";
import { editContract, gitOut, gitTarget } from "./helpers.ts";

const FAKE = join(import.meta.dirname, "fixtures/fake-app.mjs");
const json = { "content-type": "application/json" };

function setup(o: { run?: object | null; agentActive?: boolean } = {}) {
  const path = gitTarget();
  if (o.run !== null) editContract(path, (c) => (c.run = o.run ?? { command: `node ${FAKE}` }));
  const bus = new EventBus();
  const apps = new AppRunner({ bus, pollMs: 50, graceMs: 400 });
  const runner = { isActive: () => !!o.agentActive } as unknown as Runner;
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "t", path }] }, { apps, bus, runner });
  const get = async (p: string) => ({ status: (await app.request(`/api/targets/t${p}`)).status, body: (await (await app.request(`/api/targets/t${p}`)).json()) as any });
  const send = async (p: string, method = "POST", body?: unknown) => {
    const r = await app.request(`/api/targets/t${p}`, { method, headers: json, body: JSON.stringify(body ?? {}) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const waitState = async (state: string) => {
    for (let i = 0; i < 200; i++) {
      if ((await get("/app")).body.app.state === state) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`never reached ${state}: ${JSON.stringify((await get("/app")).body.app)}`);
  };
  return { path, app, apps, get, send, waitState };
}

test("app page: a contract with run is configured, nothing is running yet", async () => {
  const { get } = setup({ run: { command: "npm run dev", cwd: ".", readyTimeoutSeconds: 30 } });
  const { status, body } = await get("/app");
  assert.equal(status, 200);
  assert.equal(body.configured, true);
  assert.deepEqual(body.run, { command: "npm run dev", cwd: ".", port: null, url: null, readyTimeoutSeconds: 30 });
  assert.equal(body.suggestion, null);
  assert.equal(body.app.state, "stopped");
  assert.equal(body.agentActive, false);
});

test("start, link, logs, restart, stop: the whole lifecycle over the API", async () => {
  const { get, send, waitState, app } = setup();
  const started = await send("/app/start");
  assert.equal(started.status, 201);
  assert.equal(started.body.app.state, "starting");
  await waitState("running");

  const page = (await get("/app")).body;
  assert.match(page.app.url, /^http:\/\/localhost:\d+$/);
  const targets = (await (await app.request("/api/targets")).json()) as any[];
  assert.deepEqual(targets[0].app, { state: "running", url: page.app.url }, "the target list carries the lamp and the link");

  const again = await send("/app/start");
  assert.equal(again.status, 409);
  assert.match(again.body.errors[0], /already running/);

  const logs = (await get("/app/logs")).body;
  assert.ok(logs.lines.some((l: any) => l.text.startsWith("$ node")));
  assert.deepEqual((await get(`/app/logs?after=${logs.next}`)).body.lines, []);
  assert.equal((await get("/app/logs?after=junk")).status, 200, "a bad cursor reads from the start");

  const pid = page.app.pid;
  const restarted = await send("/app/restart");
  assert.equal(restarted.status, 200);
  assert.notEqual(restarted.body.app.pid, pid);
  await waitState("running");

  const stopped = await send("/app/stop");
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.app.state, "stopped");
  assert.equal((await send("/app/stop")).status, 200, "stopping a stopped app is fine");
  assert.equal((await (await app.request("/api/targets")).json() as any[])[0].app.state, "stopped");
});

test("the app events reach the bus", async () => {
  const path = gitTarget();
  editContract(path, (c) => (c.run = { command: `node ${FAKE}` }));
  const bus = new EventBus();
  const seen: string[] = [];
  bus.subscribe((e) => seen.push(e.type));
  const apps = new AppRunner({ bus, pollMs: 50, graceMs: 400 });
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "t", path }] }, { apps, bus });
  await app.request("/api/targets/t/app/start", { method: "POST", headers: json, body: "{}" });
  await app.request("/api/targets/t/app/stop", { method: "POST", headers: json, body: "{}" });
  assert.ok(seen.includes("app-changed"));
});

test("no run block: start and restart say what to do, the page offers the repo's own command", async () => {
  const { path, get, send } = setup({ run: null });
  const page = (await get("/app")).body;
  assert.equal(page.configured, false);
  assert.equal(page.run, null);
  assert.equal(page.suggestion, null, "the fixture has no package.json");
  writeFileSync(join(path, "package.json"), JSON.stringify({ scripts: { dev: "vite", test: "x" } }));
  assert.equal((await get("/app")).body.suggestion, "npm run dev");
  for (const p of ["/app/start", "/app/restart"]) {
    const r = await send(p);
    assert.equal(r.status, 409);
    assert.match(r.body.errors[0], /no run command/);
  }
  assert.equal((await (await send("/app/stop")).body.app.state), "stopped");
});

test("the command comes from the contract at the moment of the start", async () => {
  const { path, send, waitState, get } = setup({ run: { command: "node -e \"process.exit(4)\"" } });
  await send("/app/start");
  await waitState("failed");
  assert.match((await get("/app")).body.app.message, /code 4/);
  editContract(path, (c) => (c.run.command = `node ${FAKE}`));
  assert.equal((await send("/app/start")).status, 201);
  await waitState("running");
  await send("/app/stop");
});

test("unknown targets and a missing runner are refused plainly", async () => {
  const { app } = setup();
  assert.equal((await app.request("/api/targets/nope/app")).status, 404);
  const bare = createApp({ host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "t", path: "/tmp" }] });
  assert.equal((await bare.request("/api/targets/t/app")).status, 503);
  assert.equal((await bare.request("/api/targets/t/app/start", { method: "POST", headers: json, body: "{}" })).status, 503);
});

test("an agent run in the target is reported, not blocked", async () => {
  const { get, send, waitState } = setup({ agentActive: true });
  assert.equal((await get("/app")).body.agentActive, true);
  assert.equal((await send("/app/start")).status, 201);
  await waitState("running");
  await send("/app/stop");
});

test("setting the command edits the contract, commits only that file, and the app can then start", async () => {
  const { path, send, get } = setup({ run: null });
  const before = gitOut(path, "rev-parse", "HEAD");
  writeFileSync(join(path, "scratch.txt"), "the owner's own work\n");
  const r = await send("/app/config", "PUT", { command: "  npm run dev  ", port: 3100 });
  assert.equal(r.status, 200);
  assert.equal(r.body.changed, true);
  assert.notEqual(gitOut(path, "rev-parse", "HEAD"), before);
  assert.equal(gitOut(path, "show", "--name-only", "--format=", "HEAD"), "factory.config.json");
  assert.ok(gitOut(path, "status", "--porcelain").includes("scratch.txt"), "other files stay uncommitted");
  const c = parseContract(readFileSync(join(path, "factory.config.json"), "utf8"));
  assert.ok(c.ok && c.contract.run?.command === "npm run dev" && c.contract.run.port === 3100);
  assert.equal((await get("/app")).body.configured, true);

  const same = await send("/app/config", "PUT", { command: "npm run dev", port: 3100 });
  assert.equal(same.body.changed, false);
});

test("setting the command: bad input, a dirty contract and a busy target are refused", async () => {
  const { path, send } = setup({ run: null });
  assert.equal((await send("/app/config", "PUT", {})).status, 400);
  const bad = await send("/app/config", "PUT", { command: "npm run dev", url: "https://example.com" });
  assert.equal(bad.status, 409);
  assert.match(bad.body.errors[0], /run\.url/);
  assert.equal(gitOut(path, "status", "--porcelain"), "", "nothing half-written");

  writeFileSync(join(path, "factory.config.json"), readFileSync(join(path, "factory.config.json"), "utf8") + "\n");
  const dirty = await send("/app/config", "PUT", { command: "npm run dev" });
  assert.equal(dirty.status, 409);
  assert.match(dirty.body.errors[0], /uncommitted/);

  const busy = setup({ run: null, agentActive: true });
  const r = await busy.send("/app/config", "PUT", { command: "npm run dev" });
  assert.equal(r.status, 409);
  assert.match(r.body.errors[0], /run is active/);
});

test("the repo's own scripts suggest the command: dev before start, the lockfile picks the manager", () => {
  const d = gitTarget();
  const pkg = (scripts: object) => writeFileSync(join(d, "package.json"), JSON.stringify({ scripts }));
  assert.equal(devCommandOf(d), null);
  pkg({ test: "x" });
  assert.equal(devCommandOf(d), null);
  pkg({ start: "node s.js" });
  assert.equal(devCommandOf(d), "npm run start");
  pkg({ start: "node s.js", dev: "vite" });
  assert.equal(devCommandOf(d), "npm run dev");
  writeFileSync(join(d, "pnpm-lock.yaml"), "");
  assert.equal(devCommandOf(d), "pnpm run dev");
});
