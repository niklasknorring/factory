import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { EventBus } from "../src/server/events.ts";
import { ChatService } from "../src/driver/chat.ts";
import { ChatStore } from "../src/driver/chat-store.ts";
import { localExecutor } from "../src/driver/executor.ts";
import type { Runner } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { FIX, gitOut, gitTarget } from "./helpers.ts";

const SID = "22222222-2222-4222-8222-222222222222";
const json = { "content-type": "application/json" };

function transcript(dir: string, reply: string): string {
  const file = join(dir, `t-${Math.random().toString(36).slice(2)}.jsonl`);
  const lines = [
    { type: "system", subtype: "init", session_id: SID, model: "fake", permissionMode: "default" },
    { type: "assistant", message: { content: [{ type: "text", text: reply }] }, session_id: SID },
    { type: "result", subtype: "success", is_error: false, session_id: SID, total_cost_usd: 0.03, num_turns: 1, result: reply },
  ];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

const intake = (o: object) => `The test reads a gitignored file.\n\n\`\`\`factory-intake\n${JSON.stringify(o)}\n\`\`\``;
const ready = (slug: string) => ({ slug, title: `Fix ${slug}`, status: "ready-for-agent", body: "Independent.\n\n## What\n\nX.\n\n## Acceptance\n\n- green\n" });

/** A runner stand-in: records what it was asked to start. */
function fakeRunner(active = false) {
  const started: string[] = [];
  const runner = {
    isActive: () => active,
    start: async ({ issue }: { issue: { path: string } }) => {
      started.push(issue.path);
      return { ok: true, run: { id: "run-1" }, finished: new Promise(() => {}) };
    },
  } as unknown as Runner;
  return { runner, started };
}

function makeApp(o: { active?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "factory-intake-"));
  const path = gitTarget();
  const trace = new TraceStore(dataDir);
  const store = new ChatStore(trace.db);
  const argsFile = join(dataDir, "args.json");
  process.env.FAKE_ARGS_FILE = argsFile;
  const service = new ChatService({ store, bus: new EventBus(), executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]), today: () => "2026-10-08", imagesDir: join(dataDir, "chat-images") });
  const { runner, started } = fakeRunner(o.active);
  const app = createApp(
    { host: "127.0.0.1", port: 4700, dataDir, targets: [{ name: "fixture", path }] },
    { trace, runner, chat: { service, store }, today: () => "2026-10-08" },
  );
  const post = (url: string, body: object) => app.request(`/api/targets/fixture${url}`, { method: "POST", headers: json, body: JSON.stringify(body) });
  const say = async (text: string, draft?: string) => {
    const r = await post("/intake", { text, ...(draft ? { draft } : {}) });
    const b = (await r.json()) as any;
    for (let i = 0; i < 200 && service.isActive("fixture", `intake:${b.draft}`); i++) await new Promise((res) => setTimeout(res, 25));
    return { status: r.status, draft: b.draft as string };
  };
  const view = async (draft: string) => (await (await app.request(`/api/targets/fixture/intake?draft=${draft}`)).json()) as any;
  const info = async () => (await (await app.request("/api/targets/fixture/intake/info")).json()) as any;
  const drafts = async () => (await info()).drafts as any[];
  const args = () => JSON.parse(readFileSync(argsFile, "utf8")).argv as string[];
  return { app, path, dataDir, post, say, view, drafts, info, args, started, service };
}

test("a draft keeps one session; its first prompt describes the backlog", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Which test fails?");
  const first = await c.say("CI fails: test_combos can't find combo_backtest_results.json");
  assert.equal(first.status, 202);
  const a = c.args();
  const prompt = a[a.indexOf("-p") + 1]!;
  assert.match(prompt, /intake chat/);
  assert.match(prompt, /\.scratch\/\*\/issues\/\*\.md/);
  assert.match(prompt, /Feature folders so far: alpha, beta/);
  assert.match(prompt, /The owner says:\n\nCI fails/);
  assert.ok(a.includes("--disallowedTools") && a.includes("Write"), "read-only, like the triage chat");
  const sid = a[a.indexOf("--session-id") + 1];

  await c.say("tests/test_combos.py", first.draft);
  const b = c.args();
  assert.equal(b[b.indexOf("--resume") + 1], sid);
  assert.equal(b[b.indexOf("-p") + 1], "tests/test_combos.py");

  const i = await c.info();
  assert.deepEqual(i.features, ["alpha", "beta"]);
  assert.ok(i.statuses.includes("needs-triage"));
  assert.deepEqual(i.pickable, ["ready-for-agent"]);
  assert.match(i.template, /## Acceptance[\s\S]*## Comments/);
  const list = await c.drafts();
  assert.deepEqual(list.map((d) => [d.id, d.firstText, d.appliedCommit]), [[first.draft, "CI fails: test_combos can't find combo_backtest_results.json", null]]);
});

test("apply writes only the new issues in one commit; the owner can change the folder", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ feature: "ci-failures", newIssues: [ready("fixture-results"), ready("second")] }));
  const { draft } = await c.say("Make it an issue.");
  const reply = (await c.view(draft)).messages[1];
  assert.equal(reply.prose, "The test reads a gitignored file.");
  assert.equal(reply.proposal.state, "ready");
  assert.equal(reply.proposal.feature, "ci-failures");
  assert.equal(reply.proposal.runnable, true);
  assert.deepEqual(
    reply.proposal.newFiles.map((f: any) => f.path),
    [".scratch/ci-failures/issues/01-fixture-results.md", ".scratch/ci-failures/issues/02-second.md"],
  );

  const r = await c.post("/intake/apply", { draft, message: reply.id, feature: "alpha" });
  const body = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(body.files, [".scratch/alpha/issues/07-fixture-results.md", ".scratch/alpha/issues/08-second.md"]);
  assert.equal(body.run, undefined, "no run unless asked");
  assert.deepEqual(gitOut(c.path, "show", "--name-only", "--format=%s", "HEAD").split("\n").filter(Boolean), [
    "chore(backlog): add 2 issues in .scratch/alpha/issues",
    ".scratch/alpha/issues/07-fixture-results.md",
    ".scratch/alpha/issues/08-second.md",
  ]);
  assert.equal(gitOut(c.path, "status", "--porcelain"), "");
  assert.match(readFileSync(join(c.path, ".scratch/alpha/issues/07-fixture-results.md"), "utf8"), /^# Fix fixture-results\n\nStatus: ready-for-agent\n/);

  assert.equal((await c.view(draft)).messages[1].proposal.state, "applied");
  assert.equal((await c.post("/intake/apply", { draft, message: reply.id })).status, 409, "applying twice is refused");
  assert.ok((await c.drafts())[0].appliedCommit);
});

test("apply and run starts the issue loop on the first new issue that can run", async () => {
  const c = makeApp();
  const human = { ...ready("decide-first"), status: "needs-triage" };
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ feature: "ci-failures", newIssues: [human, ready("then-build")] }));
  const { draft } = await c.say("Go.");
  const reply = (await c.view(draft)).messages[1];
  const r = await c.post("/intake/apply", { draft, message: reply.id, run: true });
  const body = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(body.run, { id: "run-1" });
  assert.deepEqual(c.started, [".scratch/ci-failures/issues/02-then-build.md"]);
});

test("writes are refused while a run is active, and a bad proposal is never applied", async () => {
  const busy = makeApp({ active: true });
  process.env.FAKE_TRANSCRIPT = transcript(busy.dataDir, intake({ feature: "ci", newIssues: [ready("x")] }));
  const { draft } = await busy.say("Go.");
  const reply = (await busy.view(draft)).messages[1];
  assert.equal((await busy.post("/intake/apply", { draft, message: reply.id })).status, 409);
  assert.equal((await busy.post("/issues", { feature: "ci", title: "T", status: "needs-triage", body: "" })).status, 409);
  assert.equal(existsSync(join(busy.path, ".scratch/ci")), false);

  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ feature: "CI", newIssues: [ready("x")] }));
  const bad = await c.say("Go.");
  const m = (await c.view(bad.draft)).messages[1];
  assert.equal(m.proposal.state, "blocked");
  assert.match(m.proposal.reason, /feature must be/);
  assert.equal((await c.post("/intake/apply", { draft: bad.draft, message: m.id })).status, 409);
  assert.equal(gitOut(c.path, "status", "--porcelain"), "");
});

test("an intake draft can start with a screenshot, and discarding it deletes the image", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "That's the load error.");
  const r = await c.post("/intake", { text: "What is this?", images: ["data:image/jpeg;base64," + Buffer.from("jpg").toString("base64")] });
  assert.equal(r.status, 202);
  const { draft } = (await r.json()) as { draft: string };
  for (let i = 0; i < 200 && c.service.isActive("fixture", `intake:${draft}`); i++) await new Promise((r) => setTimeout(r, 25));
  const [image] = (await c.view(draft)).messages[0].images as string[];
  assert.match(image!, /\.jpg$/);
  assert.ok(existsSync(join(c.dataDir, "chat-images", image!)));
  assert.equal((await c.post("/intake/discard", { draft })).status, 200);
  assert.equal(existsSync(join(c.dataDir, "chat-images", image!)), false);
});

test("discard forgets a draft", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Hm.");
  const { draft } = await c.say("Never mind.");
  assert.equal((await c.drafts()).length, 1);
  assert.equal((await c.post("/intake/discard", { draft })).status, 200);
  assert.deepEqual(await c.drafts(), []);
  assert.deepEqual((await c.view(draft)).messages, []);
});

test("the quick form writes one issue and can run it", async () => {
  const c = makeApp();
  const r = await c.post("/issues", { feature: "beta", title: "Quote Liiga's backtest from a fixture", status: "ready-for-agent", body: "Independent.\n\n## Acceptance\n\n- CI green\n", run: true });
  const body = (await r.json()) as any;
  assert.equal(r.status, 201, JSON.stringify(body));
  assert.deepEqual(body.files, [".scratch/beta/issues/04-quote-liiga-s-backtest-from-a-fixture.md"]);
  assert.deepEqual(c.started, body.files);
  assert.equal(gitOut(c.path, "show", "--name-only", "--format=%s", "HEAD").split("\n")[0], "chore(backlog): add .scratch/beta/issues/04-quote-liiga-s-backtest-from-a-fixture.md");
  assert.equal(gitOut(c.path, "status", "--porcelain"), "");

  assert.equal((await c.post("/issues", { feature: "beta", title: "T", status: "shipped", body: "" })).status, 400);
  assert.equal((await c.post("/issues", { feature: "../up", title: "T", status: "needs-triage", body: "" })).status, 400);
  assert.equal((await c.post("/issues", { feature: "beta", title: "two\nlines", status: "needs-triage", body: "" })).status, 400);
});
