import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConfig } from "../src/server/config.ts";

const ok = (text: string) => {
  const r = parseConfig(text, "/base");
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  return r.config;
};
const errors = (text: string) => {
  const r = parseConfig(text, "/base");
  assert.ok(!r.ok, "expected the config to be rejected");
  return r.errors;
};

test("defaults host, port and dataDir; resolves dataDir against the config's directory", () => {
  const c = ok(`{"targets": []}`);
  assert.equal(c.host, "127.0.0.1");
  assert.equal(c.port, 4700);
  assert.equal(c.dataDir, "/base/data");
});

test("keeps targets as given", () => {
  const c = ok(`{"targets": [{"name": "riddarhuset2", "path": "/w/riddarhuset2"}]}`);
  assert.deepEqual(c.targets, [{ name: "riddarhuset2", path: "/w/riddarhuset2" }]);
});

test("refuses any host that is not loopback", () => {
  for (const host of ["0.0.0.0", "192.168.1.10", "::"]) {
    const e = errors(JSON.stringify({ host, targets: [] }));
    assert.match(e[0]!, /loopback/);
  }
  for (const host of ["127.0.0.1", "::1", "localhost"]) ok(JSON.stringify({ host, targets: [] }));
});

test("collects every problem at once", () => {
  const e = errors(
    JSON.stringify({
      port: 0,
      targets: [
        { name: "a", path: "relative/path" },
        { name: "a", path: "/abs" },
        { name: "has space", path: "/abs" },
      ],
    }),
  );
  assert.equal(e.length, 4);
  assert.ok(e.some((m) => m.startsWith("port")));
  assert.ok(e.some((m) => m.includes("absolute")));
  assert.ok(e.some((m) => m.includes("used twice")));
  assert.ok(e.some((m) => m.includes("simple identifier")));
});

test("reports invalid JSON and a missing targets array", () => {
  assert.match(errors("{nope")[0]!, /not valid JSON/);
  assert.match(errors("{}")[0]!, /targets must be an array/);
});

test("agents name each agent's executable; unknown agents and empty commands are refused", () => {
  assert.deepEqual(ok(JSON.stringify({ targets: [] })).agents, {});
  assert.deepEqual(ok(JSON.stringify({ targets: [], agents: { copilot: { command: ["/opt/bin/copilot"] } } })).agents, { copilot: ["/opt/bin/copilot"] });
  const e = errors(JSON.stringify({ targets: [], agents: { codex: { command: ["codex"] }, claude: { command: [] } } }));
  assert.ok(e.some((m) => /agents\.codex: unknown agent; known ones are claude, copilot/.test(m)));
  assert.ok(e.some((m) => /agents\.claude\.command must be a non-empty array/.test(m)));
});
