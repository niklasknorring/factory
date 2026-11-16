import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAdapter, denyEdits } from "../src/agents/claude.ts";
import { copilotAdapter } from "../src/agents/copilot.ts";
import { clip, digestFile, referenceNote, renderTarget, type PortfolioTarget } from "../src/core/portfolio.ts";
import { planBacklog, readBacklog } from "../src/core/backlog.ts";
import { loadContract } from "../src/core/contract.ts";
import { ChatService } from "../src/driver/chat.ts";
import { ChatStore } from "../src/driver/chat-store.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { refreshPortfolio } from "../src/driver/portfolio.ts";
import { Runner } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { FIX, gitTarget } from "./helpers.ts";

const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));

/** A repo that isn't a factory target: agent instructions and a deploy workflow, no contract. */
function bareRepo(): string {
  const dir = tmp("factory-bare-");
  writeFileSync(join(dir, "CLAUDE.md"), "# bare\nDeploy: push to main, GHCR image, caddy imports /opt/proxy/conf.d.\n");
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".github/workflows/deploy.yml"), "name: deploy\non: push\n");
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "Dockerfile"), "FROM node\n");
  return dir;
}

test("the digest has an index and a page per target, from each repo's own files", () => {
  const dir = join(tmp("factory-digest-"), "portfolio");
  const ref = refreshPortfolio(
    [
      { name: "fixture", path: gitTarget({ gate: "npm run gate" }) },
      { name: "bare", path: bareRepo() },
    ],
    dir,
    () => new Date("2026-11-16T10:00:00Z"),
  );
  assert.equal(ref.dir, dir);
  assert.equal(ref.note, referenceNote(dir));

  const index = readFileSync(join(dir, "index.md"), "utf8");
  assert.match(index, /2026-11-16T10:00:00/);
  assert.match(index, /\[fixture\]\(fixture\.md\)/);
  assert.match(index, /\[bare\]\(bare\.md\): CLAUDE\.md; 1 workflow\(s\)/);

  const bare = readFileSync(join(dir, "bare.md"), "utf8");
  assert.match(bare, /Deploy: push to main, GHCR image/);
  assert.match(bare, /## \.github\/workflows\/deploy\.yml[\s\S]*name: deploy/);
  assert.match(bare, /Backlog: not readable \(no factory contract\)/);
  assert.match(bare, /`Dockerfile`/);
  assert.ok(!bare.includes("node_modules"), "build output and dependencies are not listed");

  const fixture = readFileSync(join(dir, "fixture.md"), "utf8");
  assert.match(fixture, /Gate before a commit: `npm run gate`/);
  assert.match(fixture, /Backlog features \(issues, done\):\n- /);
});

test("a rebuild drops pages of targets that left the config and tolerates a vanished repo", () => {
  const dir = join(tmp("factory-digest-"), "portfolio");
  const bare = bareRepo();
  refreshPortfolio([{ name: "bare", path: bare }, { name: "old", path: bare }], dir);
  assert.ok(existsSync(join(dir, "old.md")));
  refreshPortfolio([{ name: "bare", path: bare }, { name: "gone", path: join(bare, "missing") }], dir);
  assert.ok(!existsSync(join(dir, "old.md")));
  assert.match(readFileSync(join(dir, "gone.md"), "utf8"), /not readable \(no factory contract\)/);
});

test("long instructions are cut and a code fence inside them can't close the page's fence", () => {
  assert.equal(clip("short", 10), "short");
  assert.match(clip("x".repeat(50), 10), /^x{10}\n\n\[… cut at 10 characters/);
  const t: PortfolioTarget = {
    name: "n", path: "/p", contractProblem: null, gate: null, features: [], top: [],
    guide: { file: "CLAUDE.md", text: "before\n```sh\nnpm test\n```\nafter" },
    workflows: [],
  };
  assert.match(renderTarget(t), /````\nbefore\n```sh\nnpm test\n```\nafter\n````/);
  assert.equal(digestFile("a/b c"), "a_b_c.md");
});

test("claude gets the folder, the note, and edit rules that keep it read-only; copilot is left alone", () => {
  const loop = { agent: "claude", command: "/x {path}", gate: "true", timeoutSeconds: 60, stallSeconds: 600, disallowedTools: ["Bash(git push *)"] };
  const ref = { dir: "/data/portfolio", note: "read it" };
  const f = claudeAdapter.loopFlags(loop, ref);
  assert.deepEqual(f.slice(f.indexOf("--disallowedTools")), [
    "--disallowedTools", "Bash(git push *)", "Edit(//data/portfolio/**)",
    "--add-dir", "/data/portfolio", "--append-system-prompt", "read it",
  ]);
  assert.deepEqual(denyEdits("/a/b"), ["Edit(//a/b/**)"]);
  assert.deepEqual(claudeAdapter.loopFlags(loop), ["--disallowedTools", "Bash(git push *)"], "without a reference, nothing changes");
  assert.deepEqual(copilotAdapter.loopFlags({ ...loop, agent: "copilot", disallowedTools: undefined }, ref), []);
});

const ISSUE = ".scratch/alpha/issues/06-review-copy.md";

test("a chat's first prompt names the digest and the folder is readable; a run's agent gets it too", async () => {
  const work = tmp("factory-ref-");
  const argsFile = join(work, "args.json");
  const transcript = join(FIX, "streams/read-title.jsonl");
  Object.assign(process.env, { FAKE_TRANSCRIPT: transcript, FAKE_DELAY_MS: "0", FAKE_EXIT: "0", FAKE_ARGS_FILE: argsFile });
  delete process.env.FAKE_HANG;
  const path = gitTarget();
  const dir = join(work, "portfolio");
  let rebuilt = 0;
  const reference = () => {
    rebuilt++;
    return refreshPortfolio([{ name: "bare", path: bareRepo() }], dir);
  };
  const executor = localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]);
  const argv = () => JSON.parse(readFileSync(argsFile, "utf8")).argv as string[];
  const state = loadContract(path);
  if (state.state !== "valid") throw new Error("fixture contract invalid");

  const trace = new TraceStore(join(work, "data"));
  const chat = new ChatService({ store: new ChatStore(trace.db), executor, reference });
  assert.deepEqual(chat.send({ name: "fixture", path }, state.contract, ISSUE, "hello"), { ok: true });
  for (let i = 0; i < 200 && chat.isActive("fixture", ISSUE); i++) await new Promise((r) => setTimeout(r, 25));
  const a = argv();
  assert.ok(a[a.indexOf("-p") + 1]!.startsWith(referenceNote(dir)), "the note leads the first prompt");
  assert.ok(a.some((x, i) => x === "--add-dir" && a[i + 1] === dir), "the digest folder is readable");
  assert.ok(existsSync(join(dir, "bare.md")));
  assert.equal(rebuilt, 1);

  const b = readBacklog(path, state.contract);
  if (!b.ok) throw new Error(b.errors.join("; "));
  const issue = planBacklog(b.issues, state.contract).issues.find((i) => i.path === ".scratch/beta/issues/01-first.md")!;
  const runner = new Runner({
    trace,
    executor,
    reference,
    verify: async () => ({
      results: [{ name: "stub", passed: true, detail: "" }],
      envelope: { issue: issue.path, outcome: "done", commit: null, filesChanged: [], checks: [], question: null },
    }),
  });
  const started = await runner.start({ target: { name: "fixture", path }, contract: state.contract, issue });
  assert.ok(started.ok, started.ok ? "" : started.reasons.join("; "));
  await started.finished;
  const r = argv();
  assert.ok(r.some((x, i) => x === "--add-dir" && r[i + 1] === dir));
  assert.equal(r[r.indexOf("--append-system-prompt") + 1], referenceNote(dir));
  assert.ok(r.includes(`Edit(//${dir.slice(1)}/**)`), "and cannot edit it");
});

test("a digest that fails to build never stops a run or a chat", async () => {
  const work = tmp("factory-ref-fail-");
  const path = gitTarget();
  Object.assign(process.env, { FAKE_TRANSCRIPT: join(FIX, "streams/read-title.jsonl"), FAKE_DELAY_MS: "0", FAKE_EXIT: "0", FAKE_ARGS_FILE: join(work, "args.json") });
  delete process.env.FAKE_HANG;
  const state = loadContract(path);
  if (state.state !== "valid") throw new Error("fixture contract invalid");
  const trace = new TraceStore(join(work, "data"));
  const chat = new ChatService({
    store: new ChatStore(trace.db),
    executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]),
    reference: () => {
      throw new Error("disk full");
    },
  });
  assert.deepEqual(chat.send({ name: "fixture", path }, state.contract, ISSUE, "hello"), { ok: true });
  for (let i = 0; i < 200 && chat.isActive("fixture", ISSUE); i++) await new Promise((r) => setTimeout(r, 25));
  const argv = JSON.parse(readFileSync(join(work, "args.json"), "utf8")).argv as string[];
  assert.ok(!argv.includes("--add-dir"));
});
