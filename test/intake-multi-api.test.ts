import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createApp } from "../src/server/app.ts";
import { EventBus } from "../src/server/events.ts";
import { ChatService } from "../src/driver/chat.ts";
import { ChatStore } from "../src/driver/chat-store.ts";
import { localExecutor } from "../src/driver/executor.ts";
import type { Runner } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { editContract, FIX, gitOut, gitTarget } from "./helpers.ts";

const SID = "33333333-3333-4333-8333-333333333333";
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

const intake = (o: object) => `Both sides need a change.\n\n\`\`\`factory-intake\n${JSON.stringify(o)}\n\`\`\``;
const issue = (slug: string, more: object = {}) => ({ slug, title: `Do ${slug}`, status: "ready-for-agent", body: "Independent.\n\n## What\n\nX.\n\n## Acceptance\n\n- ok\n", ...more });

/** Two grouped targets, both with a crossLink convention; "fixture" is the one the draft lives in. */
function makeApp(o: { busy?: string; grouped?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "factory-multi-"));
  const mine = gitTarget();
  const other = gitTarget();
  for (const dir of [mine, other]) {
    editContract(dir, (c) => {
      c.status.neverPick.push("blocked");
      c.crossLink = { blockedStatus: "blocked", blockedByLine: "Blocked by {path}" };
    });
  }
  const trace = new TraceStore(dataDir);
  const store = new ChatStore(trace.db);
  const argsFile = join(dataDir, "args.json");
  process.env.FAKE_ARGS_FILE = argsFile;
  const service = new ChatService({ store, bus: new EventBus(), executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]), today: () => "2026-10-17", imagesDir: join(dataDir, "chat-images") });
  const started: string[] = [];
  const runner = {
    isActive: (name: string) => name === o.busy,
    start: async ({ target, issue }: { target: { name: string }; issue: { path: string } }) => {
      started.push(`${target.name}:${issue.path}`);
      return { ok: true, run: { id: "run-1" }, finished: new Promise(() => {}) };
    },
  } as unknown as Runner;
  const pair = [{ name: "pair", targets: ["fixture", "other"] }];
  const build = (groups: typeof pair) =>
    createApp(
      { host: "127.0.0.1", port: 4700, dataDir, targets: [{ name: "fixture", path: mine }, { name: "other", path: other }], groups },
      { trace, runner, chat: { service, store }, today: () => "2026-10-17" },
    );
  let app = build(o.grouped === false ? [] : pair);
  /** Group the targets from now on, as after editing factory.json and restarting. */
  const regroup = () => {
    app = build(pair);
  };
  const post = (url: string, body: object) => app.request(`/api/targets/fixture${url}`, { method: "POST", headers: json, body: JSON.stringify(body) });
  const say = async (text: string) => {
    const r = await post("/intake", { text });
    const b = (await r.json()) as any;
    for (let i = 0; i < 200 && service.isActive("fixture", `intake:${b.draft}`); i++) await new Promise((res) => setTimeout(res, 25));
    return b.draft as string;
  };
  const reply = async (draft: string) => ((await (await app.request(`/api/targets/fixture/intake?draft=${draft}`)).json()) as any).messages[1];
  const info = async () => (await (await app.request("/api/targets/fixture/intake/info")).json()) as any;
  const args = () => JSON.parse(readFileSync(argsFile, "utf8")).argv as string[];
  const head = (dir: string) => gitOut(dir, "rev-parse", "HEAD");
  return { get app() { return app; }, service, regroup, mine, other, dataDir, post, say, reply, info, args, started, head };
}

test("a draft sees its grouped targets: listed in info, named in the prompt, readable by the agent", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Which side?");
  await c.say("Show the ids the export now has.");
  const i = await c.info();
  assert.deepEqual(i.peers, [{ name: "other", features: ["alpha", "beta"] }]);
  const a = c.args();
  const prompt = a[a.indexOf("-p") + 1]!;
  assert.match(prompt, /grouped with other targets/);
  assert.ok(prompt.includes(`- other (${c.other})`));
  assert.match(prompt, /"also"/);
  assert.match(prompt, /blockedBy/);
  assert.ok(prompt.includes("can wait on other targets' issues"));
  const dirs = a.flatMap((x, k) => (a[k - 1] === "--add-dir" ? [x] : []));
  assert.ok(dirs.includes(c.other), "the agent may read the other target");

  const alone = makeApp({ grouped: false });
  process.env.FAKE_TRANSCRIPT = transcript(alone.dataDir, "Hm.");
  await alone.say("Hi");
  const b = alone.args();
  assert.doesNotMatch(b[b.indexOf("-p") + 1]!, /grouped with other targets/);
  assert.deepEqual((await alone.info()).peers, []);
});

test("one apply files in both targets, one commit each, the waiting issue blocked on the other", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(
    c.dataDir,
    intake({
      feature: "ids",
      newIssues: [issue("show-ids", { blockedBy: [{ target: "other", slug: "export-ids" }] })],
      also: [{ target: "other", feature: "alpha", newIssues: [issue("export-ids")] }],
    }),
  );
  const draft = await c.say("Show ids.");
  const m = await c.reply(draft);
  assert.equal(m.proposal.state, "ready");
  assert.deepEqual(m.proposal.newFiles.map((f: any) => f.path), [".scratch/ids/issues/01-show-ids.md"]);
  assert.deepEqual(m.proposal.others.map((p: any) => [p.target, p.feature, p.newFiles.map((f: any) => f.path), p.runnable]), [["other", "alpha", [".scratch/alpha/issues/07-export-ids.md"], true]]);

  const before = [c.head(c.mine), c.head(c.other)];
  const r = await c.post("/intake/apply", { draft, message: m.id });
  const body = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(body.parts.map((p: any) => [p.target, p.files]), [["fixture", [".scratch/ids/issues/01-show-ids.md"]], ["other", [".scratch/alpha/issues/07-export-ids.md"]]]);
  assert.equal(body.commit, body.parts[0].commit);
  for (const [dir, file] of [[c.mine, ".scratch/ids/issues/01-show-ids.md"], [c.other, ".scratch/alpha/issues/07-export-ids.md"]] as const) {
    assert.equal(gitOut(dir, "status", "--porcelain"), "", "tree is clean");
    assert.deepEqual(gitOut(dir, "show", "--name-only", "--format=", "HEAD").split("\n"), [file]);
  }
  assert.notEqual(c.head(c.mine), before[0]);
  const waiting = readFileSync(join(c.mine, ".scratch/ids/issues/01-show-ids.md"), "utf8");
  const toBlocker = relative(c.mine, join(c.other, ".scratch/alpha/issues/07-export-ids.md"));
  assert.match(waiting, new RegExp(`^# Do show-ids\\n\\nStatus: blocked\\n\\nBlocked by ${toBlocker.replaceAll(".", "\\.")}\\n\\nIndependent\\.`));
  assert.match(readFileSync(join(c.other, ".scratch/alpha/issues/07-export-ids.md"), "utf8"), /^Status: ready-for-agent$/m);

  assert.equal((await c.reply(draft)).proposal.state, "applied");
  assert.equal((await c.post("/intake/apply", { draft, message: m.id })).status, 409, "applying twice is refused");
  assert.equal(c.head(c.other), gitOut(c.other, "rev-parse", "HEAD"));
});

test("the owner can change each target's folder; the draft's own part can be empty", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ also: [{ target: "other", feature: "new-folder", newIssues: [issue("only-here")] }] }));
  const draft = await c.say("Only the other side.");
  const m = await c.reply(draft);
  assert.deepEqual([m.proposal.newFiles, m.proposal.feature], [[], ""]);
  assert.equal(m.proposal.others[0].target, "other");
  const before = c.head(c.mine);

  const r = await c.post("/intake/apply", { draft, message: m.id, folders: { other: "beta" } });
  const body = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(body.files, [".scratch/beta/issues/04-only-here.md"]);
  assert.equal(body.parts, undefined, "one target filed: the plain shape");
  assert.equal(c.head(c.mine), before, "the draft's own target is untouched");
  assert.equal((await c.reply(draft)).proposal.state, "applied");
});

test("if the second commit fails the first is taken back, and the proposal can be applied again", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ feature: "ids", newIssues: [issue("one")], also: [{ target: "other", feature: "alpha", newIssues: [issue("two")] }] }));
  const draft = await c.say("Both.");
  const m = await c.reply(draft);
  const hook = join(c.other, ".git/hooks/pre-commit");
  writeFileSync(hook, "#!/bin/sh\necho no >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  const before = [c.head(c.mine), c.head(c.other)];

  const r = await c.post("/intake/apply", { draft, message: m.id });
  const body = (await r.json()) as any;
  assert.equal(r.status, 409);
  assert.match(body.errors[0], /^other: committing failed/);
  assert.match(body.errors[0], /Nothing was filed in the other targets/);
  assert.deepEqual([c.head(c.mine), c.head(c.other)], before);
  for (const dir of [c.mine, c.other]) assert.equal(gitOut(dir, "status", "--porcelain"), "", "nothing left behind");
  assert.equal(existsSync(join(c.mine, ".scratch/ids")), false);
  assert.equal((await c.reply(draft)).proposal.state, "ready", "not marked applied");

  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  assert.equal((await c.post("/intake/apply", { draft, message: m.id })).status, 200);
});

test("a proposal for a target that isn't grouped, or isn't idle, writes nothing", async () => {
  const c = makeApp({ busy: "other" });
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ feature: "ids", newIssues: [issue("one")], also: [{ target: "other", feature: "alpha", newIssues: [issue("two")] }] }));
  const draft = await c.say("Both.");
  const m = await c.reply(draft);
  const r = await c.post("/intake/apply", { draft, message: m.id });
  assert.equal(r.status, 409);
  assert.match(((await r.json()) as any).errors[0], /a run is active on other/);
  assert.equal(existsSync(join(c.mine, ".scratch/ids")), false, "not even in the idle target");

  const lone = makeApp({ grouped: false });
  process.env.FAKE_TRANSCRIPT = transcript(lone.dataDir, intake({ feature: "ids", newIssues: [issue("one")], also: [{ target: "other", feature: "alpha", newIssues: [issue("two")] }] }));
  const d2 = await lone.say("Both.");
  const m2 = await lone.reply(d2);
  assert.equal(m2.proposal.state, "blocked");
  assert.match(m2.proposal.reason, /"other" is not grouped with fixture, which has no grouped targets/);

  const selfRef = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(selfRef.dataDir, intake({ also: [{ target: "fixture", feature: "ids", newIssues: [issue("one")] }] }));
  const m3 = await selfRef.reply(await selfRef.say("Me."));
  assert.match(m3.proposal.reason, /not in also/);
});

test("create and run starts the loop in whichever target has an issue that can run", async () => {
  const c = makeApp();
  const waiting = issue("wait", { blockedBy: [{ target: "other", slug: "build" }] });
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ feature: "ids", newIssues: [waiting], also: [{ target: "other", feature: "alpha", newIssues: [issue("build")] }] }));
  const draft = await c.say("Go.");
  const m = await c.reply(draft);
  assert.equal(m.proposal.runnable, true);
  const r = await c.post("/intake/apply", { draft, message: m.id, run: true });
  const body = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual(body.run, { id: "run-1", target: "other" });
  assert.deepEqual(c.started, ["other:.scratch/alpha/issues/07-build.md"], "the blocked issue is not picked");
});

test("a proposal with a key the factory doesn't know is blocked, not filed in the wrong target", async () => {
  const c = makeApp();
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, intake({ feature: "ids", newIssues: [issue("one", { repo: "other" })] }));
  const m = await c.reply(await c.say("Both."));
  assert.equal(m.proposal.state, "blocked");
  assert.match(m.proposal.reason, /unknown key "repo".*"also" part/);
  assert.equal(gitOut(c.mine, "status", "--porcelain"), "");
});

test("a draft started before its target was grouped hears about the group on its next turn, once", async () => {
  const c = makeApp({ grouped: false });
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Which side?");
  const draft = await c.say("Show ids.");
  const text = async (t: string) => {
    const r = await c.post("/intake", { text: t, draft });
    assert.equal(r.status, 202);
    for (let i = 0; i < 200 && c.service.isActive("fixture", `intake:${draft}`); i++) await new Promise((res) => setTimeout(res, 25));
    const a = c.args();
    return a[a.indexOf("-p") + 1]!;
  };
  assert.equal(await text("Still no group."), "Still no group.", "no group, nothing added");

  // The same draft, now with a group: a new app over the same database stands in for a restart.
  c.regroup();
  const first = await text("Now grouped.");
  assert.match(first, /grouped with this repository have changed/);
  assert.ok(first.includes(`- other (${c.other})`));
  assert.match(first, /Now grouped\.$/);
  assert.equal(await text("And again."), "And again.", "told once");
});
