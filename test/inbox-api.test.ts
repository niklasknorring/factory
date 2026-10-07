import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { gitOut, gitTarget } from "./helpers.ts";

const ISSUE = ".scratch/beta/issues/02-needs-answer.md";
const json = { "content-type": "application/json" };

function makeApp() {
  const path = gitTarget();
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-inbox-")));
  const app = createApp(
    { host: "127.0.0.1", port: 4700, dataDir: "/unused", targets: [{ name: "fixture", path }] },
    { trace, today: () => "2026-10-07" },
  );
  const answer = (body: object) => app.request("/api/targets/fixture/answer", { method: "POST", headers: json, body: JSON.stringify(body) });
  return { app, path, trace, answer };
}

test("the inbox lists escalated issues with their latest question and escalating run", async () => {
  const { app, trace } = makeApp();
  trace.createRun({ id: "r1", target: "fixture", issue: ISSUE, loop: "issue", prompt: "p", sessionId: "s" });
  trace.finishRun("r1", { status: "escalated", error: "escalated by the agent: ?" });
  const items = (await (await app.request("/api/targets/fixture/inbox")).json()) as any[];
  assert.equal(items.length, 1);
  assert.equal(items[0].issue.path, ISSUE);
  assert.match(items[0].question, /^### 2026-10-06 — Escalated by the agent\n\nWhich table/);
  assert.deepEqual([items[0].run.id, items[0].run.status], ["r1", "escalated"]);
});

test("answering appends the answer, requeues, and commits only the issue", async () => {
  const { app, path, answer } = makeApp();
  const r = await answer({ issue: ISSUE, answer: "Use `EntryNote`.", requeue: true });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const text = readFileSync(join(path, ISSUE), "utf8");
  assert.match(text, /^Status: ready-for-agent$/m);
  assert.ok(text.endsWith("2026-10-07 — Answer from the owner:\n\nUse `EntryNote`.\n"));
  assert.deepEqual(gitOut(path, "show", "--name-only", "--format=%s", "HEAD").split("\n").filter(Boolean), [
    `chore(backlog): answer ${ISSUE}`,
    ISSUE,
  ]);
  assert.equal(gitOut(path, "status", "--porcelain"), "");
  const inbox = (await (await app.request("/api/targets/fixture/inbox")).json()) as any[];
  assert.equal(inbox.length, 0, "answered issue left the inbox");
});

test("answering without requeue keeps the escalated status", async () => {
  const { path, answer } = makeApp();
  assert.equal((await answer({ issue: ISSUE, answer: "Thinking about it.", requeue: false })).status, 200);
  assert.match(readFileSync(join(path, ISSUE), "utf8"), /^Status: needs-info$/m);
});

test("refuses: empty answers, issues not waiting on an answer, the owner's uncommitted edits", async () => {
  const { path, answer } = makeApp();
  assert.equal((await answer({ issue: ISSUE, answer: "  " })).status, 400);
  assert.equal((await answer({ issue: ".scratch/beta/issues/01-first.md", answer: "x" })).status, 409);
  writeFileSync(join(path, ISSUE), readFileSync(join(path, ISSUE), "utf8") + "my draft\n");
  const r = await answer({ issue: ISSUE, answer: "x" });
  assert.equal(r.status, 409);
  assert.match(((await r.json()) as any).errors[0], /uncommitted changes/);
  assert.ok(readFileSync(join(path, ISSUE), "utf8").endsWith("my draft\n"), "the owner's edit is untouched");
});
