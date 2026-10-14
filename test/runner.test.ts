import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { planBacklog, readBacklog } from "../src/core/backlog.ts";
import { loadContract } from "../src/core/contract.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Runner, type RunnerDeps, type StartResult } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { EventBus, type FactoryEvent } from "../src/server/events.ts";
import { FIX, gitOut, gitTarget, pidAlive } from "./helpers.ts";

const TRANSCRIPT = join(FIX, "streams/read-title.jsonl");
const FAKE = join(FIX, "fake-claude.mjs");
const ISSUE = ".scratch/beta/issues/01-first.md";

function setup(env: Record<string, string> = {}, command = [process.execPath, FAKE], verify?: RunnerDeps["verify"], skipPathCheck = false) {
  for (const k of ["FAKE_ARGS_FILE", "FAKE_HANG", "FAKE_PID_FILE", "FAKE_IGNORE_TERM", "FAKE_TAIL_MS"]) delete process.env[k];
  Object.assign(process.env, { FAKE_TRANSCRIPT: TRANSCRIPT, FAKE_DELAY_MS: "0", FAKE_EXIT: "0" }, env);
  const path = gitTarget();
  const target = { name: "fixture", path };
  const s = loadContract(path);
  if (s.state !== "valid") throw new Error("fixture contract invalid");
  const b = readBacklog(path, s.contract);
  if (!b.ok) throw new Error(b.errors.join("; "));
  const plan = planBacklog(b.issues, s.contract);
  const issue = (p = ISSUE) => plan.issues.find((i) => i.path === p)!;
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-runner-")));
  const bus = new EventBus();
  const seen: FactoryEvent[] = [];
  bus.subscribe((e) => seen.push(e));
  const local = localExecutor(command);
  const executor = skipPathCheck ? { start: local.start } : local;
  const runner = new Runner({ trace, executor, bus, stopGraceMs: 300, ...(verify ? { verify } : {}) });
  const start = (p?: string) => runner.start({ target, contract: s.contract, issue: issue(p) });
  return { path, trace, seen, runner, start };
}

function started(r: StartResult) {
  assert.ok(r.ok, r.ok ? "" : r.reasons.join("; "));
  return r;
}

// This test is about streaming and storage; verification has its own tests (verify.test.ts).
const alwaysPasses: RunnerDeps["verify"] = async () => ({
  results: [{ name: "stub", passed: true, detail: "" }],
  envelope: { issue: ISSUE, outcome: "done", commit: null, filesChanged: [], checks: [], question: null },
});

test("a run passes preflight, stores every event, and keeps the raw stream verbatim", async () => {
  const argsFile = join(mkdtempSync(join(tmpdir(), "factory-args-")), "args.json");
  const { path, trace, seen, runner, start } = setup({ FAKE_ARGS_FILE: argsFile }, [process.execPath, FAKE], alwaysPasses);
  const { run, finished } = started(await start());
  assert.equal(run.status, "running");
  assert.equal(run.headAtStart, gitOut(path, "rev-parse", "HEAD"));
  assert.ok(runner.isActive("fixture"));

  const done = await finished;
  assert.equal(done.status, "done");
  assert.deepEqual(done.usage, { amount: 0.3302604, unit: "usd" });
  assert.equal(done.agent, "claude");
  assert.equal(done.turns, 2);
  assert.equal(done.error, null);
  assert.deepEqual(done.commits, []);
  assert.ok(!runner.isActive("fixture"));

  const { argv, cwd, session } = JSON.parse(readFileSync(argsFile, "utf8"));
  assert.equal(session, "run");
  assert.deepEqual(argv.slice(0, 2), ["-p", `/issue-loop ${ISSUE}`]);
  assert.equal(argv[argv.indexOf("--session-id") + 1], run.sessionId);
  assert.ok(argv.includes("stream-json") && argv.includes("--verbose"));
  assert.ok(!argv.includes("--allowedTools"), "no loop options, no extra flags");
  assert.equal(cwd, path);

  const expectedRaw = readFileSync(TRANSCRIPT, "utf8").replaceAll("11111111-1111-4111-8111-111111111111", run.sessionId);
  assert.equal(readFileSync(trace.rawPath(run.id), "utf8"), expectedRaw);

  const phases = trace.phases(run.id);
  assert.deepEqual(phases.map((p) => [p.name, p.status]), [["preflight", "done"], ["agent", "done"], ["stop-hook", "done"], ["verify", "done"]]);
  const events = trace.events(run.id);
  assert.deepEqual(events.map((e) => e.event.kind), ["hook", "hook", "other", "init", "tool_use", "tool_result", "text", "result"]);
  assert.ok(events.every((e) => e.phaseId === phases[1]!.id));
  assert.deepEqual(trace.events(run.id, events[5]!.id).map((e) => e.event.kind), ["text", "result"], "cursor read");
  assert.ok(seen.some((e) => e.type === "run-changed" && e.runId === run.id));
});

test("a non-zero exit fails the run with the reason", async () => {
  const { start } = setup({ FAKE_EXIT: "2" });
  const run = await started(await start()).finished;
  assert.equal(run.status, "failed");
  assert.match(run.error!, /exited with code 2: fake failure/);
});

test("a missing agent program is refused in preflight, before the target is touched", async () => {
  const { start, trace } = setup({}, ["/no/such/claude-binary"]);
  const r = await start();
  assert.ok(!r.ok && r.run);
  assert.match(r.reasons.join("; "), /Claude Code is not installed: "\/no\/such\/claude-binary" is not on PATH/);
  assert.equal(r.run.status, "failed");
  assert.deepEqual(trace.phases(r.run.id).map((p) => [p.name, p.status]), [["preflight", "failed"]]);
});

test("an agent that can't be spawned fails the run instead of crashing the server", async () => {
  // An executor that skips the PATH check, so the spawn itself fails.
  const { start, trace } = setup({}, ["/no/such/claude-binary"], undefined, true);
  const run = await started(await start()).finished;
  assert.equal(run.status, "failed");
  assert.match(run.error!, /could not start the agent/);
  assert.deepEqual(trace.phases(run.id).map((p) => p.status), ["done", "failed"]);
});

test("preflight refuses a dirty tree and lists the files, untracked included", async () => {
  const { path, start, trace, runner } = setup();
  writeFileSync(join(path, "notes.txt"), "mine\n");
  writeFileSync(join(path, ".scratch/alpha/issues/01-annotation-anchor.md"), "# changed\n\nStatus: ready-for-agent\n");
  const r = await start();
  assert.ok(!r.ok);
  assert.match(r.reasons.join(" "), /2 uncommitted files; commit, stash or ignore them first/);
  assert.deepEqual(r.dirty!.sort(), [".scratch/alpha/issues/01-annotation-anchor.md", "notes.txt"]);
  assert.equal(r.run!.status, "failed");
  assert.match(r.run!.error!, /^preflight:/);
  assert.deepEqual(trace.phases(r.run!.id).map((p) => [p.name, p.status]), [["preflight", "failed"]]);
  assert.ok(!runner.isActive("fixture"), "lock released after a refusal");
});

test("preflight refuses the wrong branch and an issue that stopped being pickable", async () => {
  const { path, start } = setup();
  gitOut(path, "checkout", "-q", "-b", "feature");
  const wrongBranch = await start();
  assert.ok(!wrongBranch.ok);
  assert.match(wrongBranch.reasons.join(" "), /on branch "feature", the contract says "main"/);

  gitOut(path, "checkout", "-q", "main");
  // The board said pickable; the file on disk now says otherwise.
  writeFileSync(join(path, ISSUE), "# First beta slice\n\nStatus: needs-info\n\nIndependent.\n");
  gitOut(path, "-c", "user.name=t", "-c", "user.email=t@e.invalid", "commit", "-qam", "flip");
  const stale = await start();
  assert.ok(!stale.ok);
  assert.match(stale.reasons.join(" "), /can't run any more \(needs-info/);
});

test("preflight refuses a folder that is not a git repository", async () => {
  const { path, start } = setup();
  gitOut(path, "init", "-q"); // still a repo; now break it
  writeFileSync(join(path, ".git", "HEAD"), "garbage");
  const r = await start();
  assert.ok(!r.ok);
  assert.match(r.reasons.join(" "), /not a usable git repository/);
});

test("two simultaneous starts on one target: exactly one runs", async () => {
  const { start } = setup({ FAKE_DELAY_MS: "20" }, [process.execPath, FAKE], alwaysPasses);
  const [a, b] = await Promise.all([start(), start(".scratch/alpha/issues/01-annotation-anchor.md")]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  const refused = [a, b].find((r) => !r.ok)!;
  assert.ok(!refused.ok && /already active/.test(refused.reasons[0]!));
  await (a.ok ? a : (b as Extract<StartResult, { ok: true }>)).finished;
});

test("stop: kills the agent and its children, stashes leftovers, keeps the agent's commits", async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), "factory-pid-")), "child.pid");
  const { path, start, runner, trace } = setup({ FAKE_HANG: "1", FAKE_PID_FILE: pidFile });
  const { run, finished } = started(await start());

  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(20);
  const childPid = Number(readFileSync(pidFile, "utf8"));
  assert.ok(pidAlive(childPid), "the agent's child is running before stop");

  assert.ok(runner.stop(run.id));
  const done = await finished;

  assert.equal(done.status, "aborted");
  assert.equal(done.stash, `factory/${run.id}`);
  assert.deepEqual(done.commits.map((c) => c.replace(/^\w+ /, "")), ["feat: fake agent work"]);
  assert.equal(gitOut(path, "status", "--porcelain"), "", "tree is clean");
  assert.match(gitOut(path, "stash", "list"), new RegExp(`factory/${run.id}`));
  assert.match(gitOut(path, "stash", "show", "--include-untracked", "--name-only", "stash@{0}"), /agent-wip\.txt/);
  assert.ok(existsSync(join(path, "agent-committed.txt")), "committed work stays");
  assert.deepEqual(trace.phases(run.id).map((p) => [p.name, p.status]), [["preflight", "done"], ["agent", "aborted"]]);

  for (let i = 0; i < 50 && pidAlive(childPid); i++) await sleep(20);
  assert.ok(!pidAlive(childPid), "no process from the run is still alive");
  assert.ok(!runner.isActive("fixture"));
  assert.equal(runner.stop(run.id), false, "stopping a finished run does nothing");
});

test("stop: an agent that ignores SIGTERM is killed after the grace period", async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), "factory-pid-")), "child.pid");
  const { start, runner } = setup({ FAKE_HANG: "1", FAKE_PID_FILE: pidFile, FAKE_IGNORE_TERM: "1" });
  const { run, finished } = started(await start());
  for (let i = 0; i < 200 && !existsSync(pidFile); i++) await sleep(20);
  const t0 = Date.now();
  runner.stop(run.id);
  const done = await finished;
  assert.equal(done.status, "aborted");
  assert.ok(Date.now() - t0 >= 250, "waited for the grace period before SIGKILL");
});

test("a slow Stop hook after the result is its own phase, with its events", async () => {
  const { start, trace } = setup({ FAKE_TAIL_MS: "400" }, [process.execPath, FAKE], alwaysPasses);
  const run = await started(await start()).finished;
  assert.equal(run.status, "done");
  const phases = trace.phases(run.id);
  assert.deepEqual(phases.map((p) => `${p.name}:${p.status}`), ["preflight:done", "agent:done", "stop-hook:done", "verify:done"]);
  const hook = phases[2]!;
  assert.ok(Date.parse(hook.endedAt!) - Date.parse(hook.startedAt) >= 350, "the hook's time is on the hook phase");
  const hookEvents = trace.events(run.id).filter((e) => e.phaseId === hook.id).map((e) => e.event.kind);
  assert.deepEqual(hookEvents, ["hook", "hook"]);
});

test("a stop-hook that fails the exit code fails the run, and the hook phase shows it", async () => {
  const { start, trace } = setup({ FAKE_TAIL_MS: "50", FAKE_EXIT: "1" }, [process.execPath, FAKE], alwaysPasses);
  const run = await started(await start()).finished;
  assert.equal(run.status, "failed");
  assert.deepEqual(trace.phases(run.id).slice(1).map((p) => `${p.name}:${p.status}`), ["agent:done", "stop-hook:failed"]);
});

test("a run that exceeds timeoutSeconds is stopped, cleaned up and marked timed-out", async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), "factory-pid-")), "child.pid");
  for (const k of ["FAKE_ARGS_FILE", "FAKE_HANG", "FAKE_PID_FILE", "FAKE_IGNORE_TERM", "FAKE_TAIL_MS"]) delete process.env[k];
  Object.assign(process.env, { FAKE_TRANSCRIPT: TRANSCRIPT, FAKE_DELAY_MS: "0", FAKE_EXIT: "0", FAKE_HANG: "1", FAKE_PID_FILE: pidFile });
  const path = gitTarget({ timeoutSeconds: 1 });
  const s = loadContract(path);
  if (s.state !== "valid") throw new Error("contract");
  const b = readBacklog(path, s.contract);
  if (!b.ok) throw new Error();
  const issue = planBacklog(b.issues, s.contract).issues.find((i) => i.path === ISSUE)!;
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-runner-")));
  const runner = new Runner({ trace, executor: localExecutor([process.execPath, FAKE]), stopGraceMs: 200 });
  const t0 = Date.now();
  const st = await runner.start({ target: { name: "t", path }, contract: s.contract, issue });
  assert.ok(st.ok);
  const run = await st.finished;
  assert.ok(Date.now() - t0 >= 900, "ran until the timeout");
  assert.equal(run.status, "timed-out");
  assert.match(run.error!, /timed out after 1 s/);
  assert.equal(run.stash, `factory/${run.id}`);
  assert.equal(gitOut(path, "status", "--porcelain"), "");
  const childPid = Number(readFileSync(pidFile, "utf8"));
  for (let i = 0; i < 50 && pidAlive(childPid); i++) await sleep(20);
  assert.ok(!pidAlive(childPid));
});

test("a quiet agent is flagged as stalled, and the flag clears when it speaks again", async () => {
  for (const k of ["FAKE_ARGS_FILE", "FAKE_HANG", "FAKE_PID_FILE", "FAKE_IGNORE_TERM", "FAKE_TAIL_MS"]) delete process.env[k];
  Object.assign(process.env, { FAKE_TRANSCRIPT: TRANSCRIPT, FAKE_DELAY_MS: "500", FAKE_EXIT: "0" });
  const path = gitTarget({ stallSeconds: 0.25 });
  const s = loadContract(path);
  if (s.state !== "valid") throw new Error("contract");
  const b = readBacklog(path, s.contract);
  if (!b.ok) throw new Error();
  const issue = planBacklog(b.issues, s.contract).issues.find((i) => i.path === ISSUE)!;
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-runner-")));
  const runner = new Runner({ trace, executor: localExecutor([process.execPath, FAKE]), stallCheckMs: 50, verify: alwaysPasses });
  const st = await runner.start({ target: { name: "t", path }, contract: s.contract, issue });
  assert.ok(st.ok);
  const seen: boolean[] = [];
  const watch = setInterval(() => {
    const live = runner.liveState(st.run.id);
    if (live && seen.at(-1) !== live.stalled) seen.push(live.stalled);
  }, 20);
  const run = await st.finished;
  clearInterval(watch);
  assert.equal(run.status, "done");
  assert.ok(seen.includes(true), `never flagged: ${JSON.stringify(seen)}`);
  assert.ok(seen.indexOf(false, seen.indexOf(true)) !== -1, `flag never cleared: ${JSON.stringify(seen)}`);
  assert.equal(runner.liveState(st.run.id), null, "no live state after the run");
});
