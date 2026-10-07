import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { gitOut, gitTarget } from "./helpers.ts";

const ISSUE = ".scratch/alpha/issues/06-review-copy.md"; // ready-for-human, quotes a status line in Comments
const json = { "content-type": "application/json" };

function makeApp() {
  const path = gitTarget();
  const app = createApp(
    { host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "fixture", path }] },
    { today: () => "2026-10-07" },
  );
  const triage = (body: object) => app.request("/api/targets/fixture/triage", { method: "POST", headers: json, body: JSON.stringify(body) });
  return { app, path, triage };
}

const changedFiles = (path: string) => gitOut(path, "show", "--name-only", "--format=%s", "HEAD").split("\n").filter(Boolean);

test("the issue detail lists the contract's statuses", async () => {
  const { app } = makeApp();
  const d = (await (await app.request(`/api/targets/fixture/issue?path=${encodeURIComponent(ISSUE)}`)).json()) as any;
  assert.deepEqual(d.statuses, ["ready-for-agent", "ready-for-human", "needs-triage", "needs-info", "needs-human", "wontfix", "done"]);
});

test("setting a status rewrites only the status line and commits only the issue", async () => {
  const { app, path, triage } = makeApp();
  const before = readFileSync(join(path, ISSUE), "utf8");
  const r = await triage({ issue: ISSUE, status: "ready-for-agent" });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  assert.equal(readFileSync(join(path, ISSUE), "utf8"), before.replace("Status: ready-for-human", "Status: ready-for-agent"));
  assert.deepEqual(changedFiles(path), [`chore(backlog): set ${ISSUE} to ready-for-agent`, ISSUE]);
  assert.equal(gitOut(path, "status", "--porcelain"), "");
  const plan = (await (await app.request("/api/targets/fixture/backlog")).json()) as any;
  assert.ok(plan.pickOrder.includes(ISSUE), "the issue is now in the agent's queue");
});

test("done gets today's date; a note is appended under Comments in the same commit", async () => {
  const { path, triage } = makeApp();
  assert.equal((await triage({ issue: ISSUE, status: "done", note: "Copy approved by the editor." })).status, 200);
  const text = readFileSync(join(path, ISSUE), "utf8");
  assert.match(text, /^Status: done \(2026-10-07\)$/m);
  assert.ok(text.endsWith("2026-10-07 — Triage note:\n\nCopy approved by the editor.\n"));
  assert.equal(gitOut(path, "rev-list", "--count", "HEAD"), "2");
});

test("a note alone keeps the status", async () => {
  const { path, triage } = makeApp();
  assert.equal((await triage({ issue: ISSUE, note: "Waiting for the editor." })).status, 200);
  assert.match(readFileSync(join(path, ISSUE), "utf8"), /^Status: ready-for-human$/m);
  assert.deepEqual(changedFiles(path), [`chore(backlog): note on ${ISSUE}`, ISSUE]);
});

test("refuses: nothing to do, unknown statuses and issues, no change, the owner's uncommitted edits", async () => {
  const { path, triage } = makeApp();
  assert.equal((await triage({ issue: ISSUE })).status, 400);
  assert.equal((await triage({ issue: ISSUE, status: "shipped" })).status, 400);
  assert.equal((await triage({ issue: ".scratch/alpha/issues/99-nope.md", status: "done" })).status, 404);
  assert.equal((await triage({ issue: ISSUE, status: "ready-for-human" })).status, 409);
  writeFileSync(join(path, ISSUE), readFileSync(join(path, ISSUE), "utf8") + "my draft\n");
  const r = await triage({ issue: ISSUE, status: "wontfix" });
  assert.equal(r.status, 409);
  assert.match(((await r.json()) as any).errors[0], /uncommitted changes/);
  assert.ok(readFileSync(join(path, ISSUE), "utf8").endsWith("my draft\n"));
  assert.equal(gitOut(path, "rev-list", "--count", "HEAD"), "1", "nothing committed");
});
