import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppRunner, type AppView } from "../src/driver/app-runner.ts";
import type { RunSpec } from "../src/core/contract.ts";
import { EventBus, type FactoryEvent } from "../src/server/events.ts";
import { groupAlive } from "./helpers.ts";

const FAKE = join(import.meta.dirname, "fixtures/fake-app.mjs");
const dir = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-app-")));
const target = (path = dir()) => ({ name: "t", path });
// The command is the contract's own string; the fixture is configured through its environment.
const spec = (env: Record<string, string> = {}, o: Partial<RunSpec> = {}): RunSpec => ({ command: `node ${FAKE}`, cwd: ".", env, readyTimeoutSeconds: 20, ...o });

const fast = { pollMs: 50, graceMs: 400 };
async function until(fn: () => boolean, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const waitState = (r: AppRunner, state: AppView["state"]) => until(() => r.view("t").state === state, `state ${state}, now ${r.view("t").state}`);

test("start: starting, then running on the port the app opened, with a link", async () => {
  const bus = new EventBus();
  const events: FactoryEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const r = new AppRunner({ ...fast, bus });
  const started = r.start(target(), spec({ FAKE_PRINT: "1", FAKE_LISTEN_DELAY_MS: "300" }));
  assert.ok(started.ok);
  assert.equal(started.view.state, "starting");
  assert.equal(started.view.url, null, "no link before a port is open");
  await waitState(r, "running");
  const v = r.view("t");
  assert.ok(v.port && v.port > 1023);
  assert.equal(v.url, `http://localhost:${v.port}`);
  assert.deepEqual(v.ports, [v.port]);
  assert.ok(v.pid && v.readyAt && v.startedAt && !v.endedAt);
  assert.equal(r.isLive("t"), true);
  assert.ok(events.some((e) => e.type === "app-changed" && e.target === "t"));
  const text = r.logs("t").lines.map((l) => l.text).join("\n");
  assert.match(text, /^\$ node .*fake-app\.mjs/m);
  assert.match(text, new RegExp(`Local: http://localhost:${v.port}/`), "output arrives, colours stripped");
  assert.ok(!text.includes("\u001b"));
  await r.stop("t");
});

test("stop ends the app and everything it started, and says stopped", async () => {
  const d = dir();
  const pidFile = join(d, "child.pid");
  const r = new AppRunner(fast);
  assert.ok(r.start(target(d), spec({ FAKE_CHILD_PID_FILE: pidFile })).ok);
  await waitState(r, "running");
  const pid = r.view("t").pid!;
  const child = Number(readFileSync(pidFile, "utf8"));
  assert.ok(groupAlive(pid));
  const v = await r.stop("t");
  assert.equal(v.state, "stopped");
  assert.equal(v.url, null);
  assert.equal(v.pid, null);
  assert.ok(v.endedAt);
  assert.ok(!groupAlive(pid), "the whole process group is gone");
  assert.throws(() => process.kill(child, 0), "the helper process in the group is gone too");
  assert.equal((await r.stop("t")).state, "stopped", "stopping a stopped app is fine");
});

test("stop falls back to SIGKILL when the app ignores SIGTERM", async () => {
  const r = new AppRunner(fast);
  assert.ok(r.start(target(), spec({ FAKE_IGNORE_TERM: "1" })).ok);
  await waitState(r, "running");
  const pid = r.view("t").pid!;
  const v = await r.stop("t");
  assert.equal(v.state, "stopped");
  assert.ok(!groupAlive(pid));
});

test("restart: a new process, running again, with the old one gone", async () => {
  const r = new AppRunner(fast);
  assert.ok(r.start(target(), spec()).ok);
  await waitState(r, "running");
  const first = r.view("t").pid!;
  const again = await r.restart(target(), spec());
  assert.ok(again.ok);
  await waitState(r, "running");
  assert.notEqual(r.view("t").pid, first);
  assert.ok(!groupAlive(first));
  const lines = r.logs("t").lines.map((l) => l.text);
  assert.equal(lines.filter((l) => l.startsWith("$ node")).length, 2, "logs of both starts are kept");
  await r.stop("t");
});

test("start while running or stopping is refused", async () => {
  const r = new AppRunner(fast);
  assert.ok(r.start(target(), spec()).ok);
  const twice = r.start(target(), spec());
  assert.ok(!twice.ok && /already starting/.test(twice.reason));
  await waitState(r, "running");
  const stopping = r.stop("t");
  const during = r.start(target(), spec());
  assert.ok(!during.ok && /still stopping/.test(during.reason));
  await stopping;
});

test("a crash after running is crashed, with the exit code; start works again after it", async () => {
  const r = new AppRunner(fast);
  assert.ok(r.start(target(), spec({ FAKE_EXIT_AFTER_MS: "700", FAKE_EXIT: "3" })).ok);
  await waitState(r, "running");
  await waitState(r, "crashed");
  const v = r.view("t");
  assert.equal(v.exitCode, 3);
  assert.equal(v.message, "exited with code 3");
  assert.equal(v.url, null);
  assert.ok(v.endedAt);
  assert.equal(r.isLive("t"), false);
  assert.ok(r.start(target(), spec()).ok, "a crashed app can be started again");
  await waitState(r, "running");
  assert.equal(r.view("t").exitCode, null, "the old exit code is cleared");
  await r.stop("t");
});

test("exiting before any port opened is failed; exiting cleanly later is just stopped", async () => {
  const r = new AppRunner(fast);
  assert.ok(r.start(target(), spec({ FAKE_NO_LISTEN: "1", FAKE_EXIT_AFTER_MS: "100", FAKE_EXIT: "2" })).ok);
  await waitState(r, "failed");
  assert.equal(r.view("t").message, "exited with code 2 before it opened a port");

  assert.ok(r.start(target(), spec({ FAKE_EXIT_AFTER_MS: "800", FAKE_EXIT: "0" })).ok);
  await waitState(r, "running");
  await waitState(r, "stopped");
  assert.equal(r.view("t").message, null);
});

test("an app that never opens a port is failed after the ready timeout, and killed", async () => {
  const r = new AppRunner({ ...fast });
  const s = spec({ FAKE_NO_LISTEN: "1" }, { readyTimeoutSeconds: 1 });
  assert.ok(r.start(target(), s).ok);
  const pid = r.view("t").pid!;
  await waitState(r, "failed");
  assert.equal(r.view("t").message, "no port opened within 1 s");
  assert.ok(!groupAlive(pid));
});

test("a command that cannot start, or a folder that is not there, is failed with a reason", async () => {
  const r = new AppRunner(fast);
  const missing = r.start(target(), spec({}, { cwd: "nope" }));
  assert.ok(!missing.ok && /"nope" does not exist/.test(missing.reason));
  assert.equal(r.view("t").state, "failed");
  assert.match(r.view("t").message!, /does not exist/);

  assert.ok(r.start(target(), spec({}, { command: "definitely-not-a-command-xyz" })).ok);
  await waitState(r, "failed");
  assert.match(r.view("t").message!, /exited with code 127 before it opened a port/);
  assert.match(r.logs("t").lines.map((l) => l.text).join("\n"), /not found/);
});

test("cwd and env: the app runs in the folder, with the contract's env and without the factory's", async () => {
  const d = dir();
  const sub = join(d, "app");
  (await import("node:fs")).mkdirSync(sub);
  const envFile = join(d, "env.json");
  process.env.FACTORY_SECRET_TEST = "x";
  process.env.NODE_ENV = "production";
  try {
    const r = new AppRunner(fast);
    assert.ok(r.start(target(d), spec({ FAKE_ENV_FILE: envFile, API_URL: "http://localhost:9" }, { cwd: "app" })).ok);
    await waitState(r, "running");
    const got = JSON.parse(readFileSync(envFile, "utf8")) as { env: Record<string, string>; cwd: string };
    assert.equal(realpathSync(got.cwd), sub);
    assert.equal(got.env.API_URL, "http://localhost:9");
    assert.equal(got.env.FACTORY_SECRET_TEST, undefined);
    assert.equal(got.env.NODE_ENV, undefined);
    await r.stop("t");
  } finally {
    delete process.env.FACTORY_SECRET_TEST;
    delete process.env.NODE_ENV;
  }
});

test("a pinned port is injected as PORT, the app listens there, and the link is the contract's", async () => {
  const r = new AppRunner(fast);
  const port = 40000 + Math.floor(Math.random() * 20000);
  assert.ok(r.start(target(), spec({}, { port, url: `http://localhost:${port}/home` })).ok);
  await waitState(r, "running");
  const v = r.view("t");
  assert.equal(v.port, port);
  assert.equal(v.url, `http://localhost:${port}/home`);
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.match(await res.text(), /hello from the app/);
  await r.stop("t");
});

test("logs: numbered, readable after a cursor, and capped", async () => {
  const r = new AppRunner(fast);
  assert.ok(r.start(target(), { ...spec(), command: `node -e "for (let i=1;i<=2600;i++) console.log('line '+i); setInterval(()=>{},1000)"` }).ok);
  await until(() => r.logs("t").lines.some((l) => l.text === "line 2600"), "all lines");
  const all = r.logs("t");
  assert.ok(all.lines.length <= 2500, "the buffer is bounded");
  assert.ok(all.lines.length >= 2000);
  assert.equal(all.lines.at(-1)!.text, "line 2600");
  assert.equal(all.next, all.lines.at(-1)!.n);
  assert.deepEqual(r.logs("t", all.next).lines, []);
  assert.equal(r.logs("t", all.next - 2).lines.length, 2);
  assert.deepEqual(r.logs("unknown"), { lines: [], next: 0 });
  await r.stop("t");
});

test("stopAll ends every app", async () => {
  const r = new AppRunner(fast);
  assert.ok(r.start({ name: "a", path: dir() }, spec()).ok);
  assert.ok(r.start({ name: "b", path: dir() }, spec()).ok);
  const pids = [r.view("a").pid!, r.view("b").pid!];
  await r.stopAll();
  assert.equal(r.view("a").state, "stopped");
  assert.equal(r.view("b").state, "stopped");
  for (const p of pids) assert.ok(!groupAlive(p));
});

test("a target never started reads as stopped", () => {
  const v = new AppRunner().view("fresh");
  assert.equal(v.state, "stopped");
  assert.equal(v.command, null);
  assert.equal(v.url, null);
});
