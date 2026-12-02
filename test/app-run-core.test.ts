import { test } from "node:test";
import assert from "node:assert/strict";
import { appEnv, appLink, appPids, appTone, parseLsofPorts, parseProcessTable, pinnedPort, portInLine, stripAnsi } from "../src/core/app-run.ts";
import { parseContract } from "../src/core/contract.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const spec = (o: object = {}) => ({ command: "npm run dev", cwd: ".", env: {}, readyTimeoutSeconds: 60, ...o });

test("lsof names become ports, lowest first, without duplicates", () => {
  const out = "p100\nn*:5173\nn127.0.0.1:3000\nn[::1]:3000\nn[::1]:24678\nf12\n";
  assert.deepEqual(parseLsofPorts(out), [3000, 5173, 24678]);
  assert.deepEqual(parseLsofPorts(""), []);
});

test("the app is the root, its children and its process group, not unrelated processes", () => {
  const rows = parseProcessTable(
    [
      "    1     0     1",
      "  100     1   100", // sh, the root
      "  101   100   100", // npm
      "  102   101   100", // node
      "  103   102   103", // a child that started its own group
      "  104   103   103", // that child's child
      "  200     1   200", // unrelated
      "  201   104   104", // another descendant, in yet another group
      "garbage line",
    ].join("\n"),
  );
  assert.deepEqual(appPids(rows, 100).sort(), [100, 101, 102, 103, 104, 201]);
});

test("a dev server's announced address gives a port, colours or not", () => {
  assert.equal(portInLine(stripAnsi("  \u001b[32m➜\u001b[0m  Local:   http://localhost:5173/")), 5173);
  assert.equal(portInLine("- Local:        http://localhost:3001"), 3001);
  assert.equal(portInLine("ready on http://0.0.0.0:8080"), 8080);
  assert.equal(portInLine("listening on http://[::1]:4000"), 4000);
  assert.equal(portInLine("see https://example.com:443/docs"), null);
  assert.equal(portInLine("no address here"), null);
});

test("the link is the contract's own url, else localhost at the port found", () => {
  assert.equal(appLink(spec(), 5173), "http://localhost:5173");
  assert.equal(appLink(spec(), null), null);
  assert.equal(appLink(spec({ url: "http://localhost:3000/app" }), null), "http://localhost:3000/app");
});

test("a pinned port comes from port, else from the url", () => {
  assert.equal(pinnedPort(spec()), null);
  assert.equal(pinnedPort(spec({ port: 4000 })), 4000);
  assert.equal(pinnedPort(spec({ url: "http://localhost:3005/" })), 3005);
  assert.equal(pinnedPort(spec({ url: "http://localhost/" })), 80);
});

test("the app's environment drops the factory's own and npm's variables, then adds the contract's", () => {
  const env = appEnv(
    { PATH: "/bin", HOME: "/h", NODE_ENV: "production", PORT: "4700", npm_config_x: "1", INIT_CWD: "/f", FACTORY_CLAUDE: "[]", KEEP: "yes", GONE: undefined },
    spec({ env: { API_URL: "http://localhost:9" }, port: 4000 }),
  );
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", KEEP: "yes", API_URL: "http://localhost:9", PORT: "4000" });
});

test("lamp tones", () => {
  assert.deepEqual(
    (["running", "starting", "stopping", "crashed", "failed", "stopped"] as const).map(appTone),
    ["ready", "running", "running", "stop", "stop", "idle"],
  );
});

// ---- the contract's run block ----

const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/target/factory.config.json"), "utf8"));
const withRun = (run: unknown) => parseContract(JSON.stringify({ ...FIXTURE, run }));
const errorsOf = (run: unknown) => {
  const r = withRun(run);
  assert.ok(!r.ok, "expected the run block to be rejected");
  return r.errors;
};

test("run block: defaults fill in, and no block means no run", () => {
  const r = withRun({ command: "npm run dev" });
  assert.ok(r.ok);
  assert.deepEqual(r.contract.run, { command: "npm run dev", cwd: ".", env: {}, readyTimeoutSeconds: 60 });
  const none = parseContract(JSON.stringify(FIXTURE));
  assert.ok(none.ok && none.contract.run === undefined);
});

test("run block: every field kept", () => {
  const r = withRun({ command: "make serve", cwd: "app", env: { A: "1" }, port: 4010, url: "http://127.0.0.1:4010/x", readyTimeoutSeconds: 120 });
  assert.ok(r.ok);
  assert.deepEqual(r.contract.run, { command: "make serve", cwd: "app", env: { A: "1" }, port: 4010, url: "http://127.0.0.1:4010/x", readyTimeoutSeconds: 120 });
});

test("run block: each bad field is named", () => {
  const e = errorsOf({ command: " ", cwd: "../x", env: { "BAD NAME": "1", OK: 2 }, port: 70000, url: "https://example.com/", readyTimeoutSeconds: 0 });
  for (const want of ["run.command", "run.cwd", "run.env.BAD NAME", "run.env.OK must be a string", "run.port", "run.url", "run.readyTimeoutSeconds"]) {
    assert.ok(e.some((m) => m.startsWith(want)), `missing "${want}" in ${JSON.stringify(e)}`);
  }
  assert.ok(errorsOf("npm run dev").some((m) => m === "run must be an object"));
  assert.ok(errorsOf({ command: "x", cwd: "/abs" }).some((m) => m.startsWith("run.cwd")));
});

test("run block: only loopback links are accepted", () => {
  for (const url of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "https://localhost:3000/"]) assert.ok(withRun({ command: "x", url }).ok, url);
  for (const url of ["http://example.com", "ftp://localhost", "javascript:alert(1)", "localhost:3000", "http://localhost.evil.com"]) assert.ok(!withRun({ command: "x", url }).ok, url);
});
