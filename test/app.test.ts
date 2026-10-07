import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { CONTRACT_FILE } from "../src/core/contract.ts";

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
