import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { CONTRACT_FILE } from "../src/core/contract.ts";
import { execFileSync } from "node:child_process";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function commitAll(path: string) {
  git(path, "init", "-q", "-b", "main");
  git(path, "config", "user.name", "test");
  git(path, "config", "user.email", "test@example.invalid");
  git(path, "add", "-A");
  git(path, "commit", "-qm", "init");
}

const dir = (name: string) => mkdtempSync(join(tmpdir(), `factory-${name}-`));
const valid = dir("valid");
copyFileSync(join(import.meta.dirname, "fixtures/target", CONTRACT_FILE), join(valid, CONTRACT_FILE));
const invalid = dir("invalid");
writeFileSync(join(invalid, CONTRACT_FILE), JSON.stringify({ backlog: "x/*.md" }));
const missing = dir("missing");

const app = createApp({
  host: "127.0.0.1",
  port: 4700,
  dataDir: "/unused",
  targets: [
    { name: "valid", path: valid },
    { name: "invalid", path: invalid },
    { name: "missing", path: missing },
    { name: "gone", path: "/no/such/dir/factory-test" },
  ],
});

test("health answers", async () => {
  const res = await app.request("/api/health");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("targets report reachability and contract state", async () => {
  const body = (await (await app.request("/api/targets")).json()) as any[];
  const byName = Object.fromEntries(body.map((t) => [t.name, t]));
  assert.deepEqual(byName.valid.contract, { state: "valid" });
  assert.deepEqual(byName.missing.contract, { state: "missing" });
  assert.equal(byName.invalid.contract.state, "invalid");
  assert.ok(byName.invalid.contract.errors.length > 1, "every problem listed, not just the first");
  assert.equal(byName.gone.reachable, false);
  assert.equal(byName.gone.contract, undefined);
});

test("sidebar groups persist separately from issue-filing groups and reject stale edits", async () => {
  const dataDir = dir("rail-groups");
  const config = {
    host: "127.0.0.1",
    port: 4700,
    dataDir,
    targets: [{ name: "valid", path: valid }, { name: "missing", path: missing }],
    groups: [{ name: "filing", targets: ["valid", "missing"] }],
  };
  const groupedApp = createApp(config);
  const postGroups = (groups: unknown, original: unknown) => groupedApp.request("/api/rail-groups", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ groups, original }),
  });
  assert.deepEqual(await (await groupedApp.request("/api/rail-groups")).json(), []);
  const groups = [{ name: "Suite", targets: ["valid"] }, { name: "Hobbies", targets: [] }];
  assert.equal((await postGroups(groups, [])).status, 200);
  assert.deepEqual(await (await createApp(config).request("/api/rail-groups")).json(), groups);
  assert.deepEqual(config.groups, [{ name: "filing", targets: ["valid", "missing"] }]);
  assert.equal((await postGroups([], [])).status, 409);
  assert.equal((await postGroups([{ name: "A", targets: ["valid"] }, { name: "B", targets: ["valid"] }], groups)).status, 400);
  assert.equal((await postGroups([{ name: " ", targets: [] }], groups)).status, 400);
  assert.deepEqual(await (await groupedApp.request("/api/rail-groups")).json(), groups);
  assert.equal((await postGroups([{ name: "Suite", targets: ["missing"] }], groups)).status, 200);
  assert.deepEqual(await (await groupedApp.request("/api/rail-groups")).json(), [{ name: "Suite", targets: ["missing"] }]);
});

test("sidebar group read errors are reported rather than silently discarded", async () => {
  const dataDir = dir("rail-groups-bad");
  writeFileSync(join(dataDir, "rail-groups.json"), "not json");
  const groupedApp = createApp({ host: "127.0.0.1", port: 4700, dataDir, targets: [] });
  const response = await groupedApp.request("/api/rail-groups");
  assert.equal(response.status, 500);
  assert.match(((await response.json()) as { errors: string[] }).errors[0]!, /Cannot read project groups/);
});

test("the project agent menu keeps separate settings for each agent and other loops", async () => {
  const path = dir("agent-switch");
  const contractPath = join(path, CONTRACT_FILE);
  const source = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/target", CONTRACT_FILE), "utf8"));
  Object.assign(source.loops.issue, {
    maxBudgetUsd: 6,
    permissionMode: "acceptEdits",
    settingSources: ["project", "local"],
    allowedTools: ["Edit", "Bash(npm run *)"],
    disallowedTools: ["Bash(git push *)", "Read(./**/.env)"],
  });
  source.loops.review = { ...source.loops.issue, agent: "claude" };
  writeFileSync(contractPath, JSON.stringify(source, null, 2));
  commitAll(path);
  const app = createApp({
    host: "127.0.0.1",
    port: 4700,
    dataDir: "/unused",
    targets: [{ name: "switchable", path }],
  });

  const response = await app.request("/api/targets/switchable/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      agent: "copilot",
      profile: { model: "gpt-4.1", allowedTools: ["shell(npm run:*)"], disallowedTools: ["shell(git push:*)"] },
    }),
  });
  assert.equal(response.status, 200);
  const responseBody = await response.json() as any;
  assert.deepEqual(responseBody, {
    agent: "copilot",
    profiles: {
      claude: {
        maxBudgetUsd: 6,
        permissionMode: "acceptEdits",
        settingSources: ["project", "local"],
        allowedTools: ["Edit", "Bash(npm run *)"],
        disallowedTools: ["Bash(git push *)", "Read(./**/.env)"],
      },
      copilot: { model: "gpt-4.1", allowedTools: ["shell(npm run:*)"], disallowedTools: ["shell(git push:*)"] },
    },
  });

  const saved = JSON.parse(readFileSync(contractPath, "utf8"));
  assert.equal(saved.loops.issue.agent, "copilot");
  assert.deepEqual(saved.loops.issue.agentProfiles, responseBody.profiles);
  assert.equal("permissionMode" in saved.loops.issue, false);
  assert.equal(saved.loops.review.agent, "claude");
  assert.equal(git(path, "status", "--porcelain"), "", "the switch is committed, so the next run's preflight sees a clean tree");
  assert.match(git(path, "log", "-1", "--format=%s"), /switch issue agent to copilot/);
  const targets = (await (await app.request("/api/targets")).json()) as { agent: string }[];
  assert.equal(targets[0]!.agent, "copilot");
  assert.deepEqual((targets[0] as any).agentProfiles, responseBody.profiles);
});

test("the project agent menu refuses invalid profiles without changing the contract", async () => {
  const path = dir("agent-invalid");
  const contractPath = join(path, CONTRACT_FILE);
  const source = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/target", CONTRACT_FILE), "utf8"));
  source.loops.issue.permissionMode = "acceptEdits";
  const original = JSON.stringify(source, null, 2);
  writeFileSync(contractPath, original);
  commitAll(path);
  const app = createApp({
    host: "127.0.0.1",
    port: 4700,
    dataDir: "/unused",
    targets: [{ name: "switchable", path }],
  });

  const invalidAgent = await app.request("/api/targets/switchable/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "unknown" }),
  });
  assert.equal(invalidAgent.status, 400);
  const incompatible = await app.request("/api/targets/switchable/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "copilot", profile: { allowedTools: ["Bash(npm run *)"] } }),
  });
  assert.equal(incompatible.status, 409);
  assert.match(((await incompatible.json()) as { errors: string[] }).errors.join("; "), /Claude Code pattern/);
  assert.equal(readFileSync(contractPath, "utf8"), original);
});

test("the project agent menu refuses to switch over the owner's uncommitted contract edits", async () => {
  const path = dir("agent-dirty");
  const contractPath = join(path, CONTRACT_FILE);
  copyFileSync(join(import.meta.dirname, "fixtures/target", CONTRACT_FILE), contractPath);
  commitAll(path);
  const edited = `${readFileSync(contractPath, "utf8").trimEnd()}\n\n`;
  writeFileSync(contractPath, edited);
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "switchable", path }] });

  const res = await app.request("/api/targets/switchable/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "claude", profile: {} }),
  });
  assert.equal(res.status, 409);
  assert.match(((await res.json()) as { errors: string[] }).errors.join(), /uncommitted/);
  assert.equal(readFileSync(contractPath, "utf8"), edited);
  assert.equal(git(path, "log", "--oneline").split("\n").length, 1);
});

const FIXTURE_TARGET = join(import.meta.dirname, "fixtures/target");
const backlogApp = createApp({
  host: "127.0.0.1",
  port: 4700,
  dataDir: "/unused",
  targets: [
    { name: "fixture", path: FIXTURE_TARGET },
    { name: "invalid", path: invalid },
    { name: "missing", path: missing },
  ],
});

test("backlog returns lanes and pick order for a valid target", async () => {
  const res = await backlogApp.request("/api/targets/fixture/backlog");
  assert.equal(res.status, 200);
  const plan = (await res.json()) as any;
  assert.equal(plan.pickOrder[0], ".scratch/beta/issues/01-first.md");
  assert.equal(plan.lanes[0].status, "ready-for-agent");
  assert.equal(plan.issues.length, 10);
});

test("backlog explains why it cannot be read", async () => {
  const unknown = await backlogApp.request("/api/targets/nope/backlog");
  assert.equal(unknown.status, 404);
  const noContract = await backlogApp.request("/api/targets/missing/backlog");
  assert.equal(noContract.status, 409);
  assert.match(((await noContract.json()) as any).errors[0], /no factory\.config\.json/);
  const bad = await backlogApp.request("/api/targets/invalid/backlog");
  assert.equal(bad.status, 409);
  assert.ok(((await bad.json()) as any).errors.length > 1);
});

test("issue detail returns the planned issue and its markdown", async () => {
  const res = await backlogApp.request("/api/targets/fixture/issue?path=.scratch/alpha/issues/02-notes.md");
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  assert.equal(body.issue.status, "done");
  assert.match(body.markdown, /## Comments\n\n2026-09-21/);
});

test("issue detail refuses paths outside the backlog", async () => {
  for (const path of ["factory.config.json", "../../../etc/passwd", ".scratch/alpha/issues/../../../factory.config.json"]) {
    const res = await backlogApp.request(`/api/targets/fixture/issue?path=${encodeURIComponent(path)}`);
    assert.equal(res.status, 404, path);
  }
});

test("guard: foreign Host, foreign Origin and non-JSON writes are refused", async () => {
  const evilHost = await backlogApp.request("http://evil.example/api/health", { headers: { host: "evil.example" } });
  assert.equal(evilHost.status, 403);
  const rebinding = await backlogApp.request("/api/targets", { headers: { host: "attacker.test:4700" } });
  assert.equal(rebinding.status, 403);

  const post = (headers: Record<string, string>) =>
    backlogApp.request("/api/targets/fixture/runs", { method: "POST", headers, body: JSON.stringify({ issue: "x" }) });
  assert.equal((await post({ origin: "https://evil.example", "content-type": "application/json" })).status, 403);
  assert.equal((await post({ "content-type": "text/plain" })).status, 415);
  // Same-machine origins pass the guard (then fail later: this app has no runner).
  assert.equal((await post({ origin: "http://127.0.0.1:4701", "content-type": "application/json" })).status, 503);
  assert.equal((await post({ "content-type": "application/json" })).status, 503);
  assert.equal((await backlogApp.request("/api/health", { headers: { host: "127.0.0.1:4700" } })).status, 200);
});
