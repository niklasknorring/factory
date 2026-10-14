import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planBacklog, readBacklog } from "../src/core/backlog.ts";
import { loadContract } from "../src/core/contract.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Runner } from "../src/driver/runner.ts";
import { TraceStore, type Run } from "../src/driver/trace.ts";
import { FIX, gitOut, gitTarget } from "./helpers.ts";

const ISSUE = ".scratch/beta/issues/01-first.md";

async function runWith(act: string, actResume = act, { gate = "true", prepare }: { gate?: string; prepare?: (path: string) => void } = {}) {
  const path = gitTarget({ gate });
  prepare?.(path);
  Object.assign(process.env, {
    FAKE_ACT: act,
    FAKE_ACT_RESUME: actResume,
    FAKE_ISSUE: ISSUE,
    FAKE_STATE: join(mkdtempSync(join(tmpdir(), "factory-state-")), "base"),
  });
  const s = loadContract(path);
  if (s.state !== "valid") throw new Error("contract");
  const b = readBacklog(path, s.contract);
  if (!b.ok) throw new Error(b.errors.join(";"));
  const issue = planBacklog(b.issues, s.contract).issues.find((i) => i.path === ISSUE)!;
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-verify-")));
  const runner = new Runner({ trace, executor: localExecutor([process.execPath, join(FIX, "fake-agent.mjs")]), today: () => "2026-10-07" });
  const started = await runner.start({ target: { name: "t", path }, contract: s.contract, issue });
  assert.ok(started.ok, started.ok ? "" : started.reasons.join("; "));
  const run = await started.finished;
  const phases = trace.phases(run.id).map((p) => `${p.name}:${p.status}`);
  const gates = (attempt: number) =>
    Object.fromEntries(trace.gateResults(run.id).filter((g) => g.attempt === attempt).map((g) => [g.name, g.passed]));
  return { run, path, phases, gates, trace };
}

const issueText = (path: string) => readFileSync(join(path, ISSUE), "utf8");

test("truthful work passes every gate and the run is done", async () => {
  const { run, phases, gates } = await runWith("complete");
  assert.equal(run.status, "done", run.error ?? "");
  assert.deepEqual(phases, ["preflight:done", "agent:done", "stop-hook:done", "verify:done"]);
  assert.deepEqual(gates(0), {
    envelope_present: true,
    commit_exists: true,
    status_is: true,
    tree_clean: true,
    envelope_matches_diff: true,
    gate_passes: true,
  });
  assert.equal(run.commits.length, 1);
  assert.deepEqual(run.usage, { amount: 0.1, unit: "usd" });
});

test("a claim the diff doesn't back fails envelope_matches_diff, and one correction fixes it", async () => {
  const { run, phases, gates, trace } = await runWith("lie", "tidy");
  assert.equal(run.status, "done", run.error ?? "");
  assert.deepEqual(phases, ["preflight:done", "agent:done", "stop-hook:done", "verify:failed", "correct:done", "stop-hook:done", "verify:done"]);
  assert.equal(gates(0).envelope_matches_diff, false);
  const detail = trace.gateResults(run.id).find((g) => g.name === "envelope_matches_diff")!.detail;
  assert.match(detail, /claimed but not changed: src\/ghost\.ts/);
  assert.equal(gates(1).envelope_matches_diff, true);
  assert.ok(run.usage?.unit === "usd" && Math.abs(run.usage.amount - 0.2) < 1e-9, "cost adds up over the agent and its correction");
});

test("the correction resumes the same session with the failed checks in its prompt", async () => {
  const argsFile = join(mkdtempSync(join(tmpdir(), "factory-args-")), "args.json");
  // fake-agent ignores FAKE_ARGS_FILE, so wrap it to record the resume call.
  const wrapper = join(mkdtempSync(join(tmpdir(), "factory-wrap-")), "wrap.mjs");
  writeFileSync(
    wrapper,
    `import { writeFileSync, appendFileSync } from "node:fs";\n` +
      `appendFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n` +
      `await import(${JSON.stringify(join(FIX, "fake-agent.mjs"))});\n`,
  );
  const path = gitTarget();
  Object.assign(process.env, { FAKE_ACT: "lie", FAKE_ACT_RESUME: "tidy", FAKE_ISSUE: ISSUE, FAKE_STATE: join(mkdtempSync(join(tmpdir(), "s-")), "b") });
  const s = loadContract(path);
  if (s.state !== "valid") throw new Error();
  const b = readBacklog(path, s.contract);
  if (!b.ok) throw new Error();
  const issue = planBacklog(b.issues, s.contract).issues.find((i) => i.path === ISSUE)!;
  const runner = new Runner({ trace: new TraceStore(mkdtempSync(join(tmpdir(), "t-"))), executor: localExecutor([process.execPath, wrapper]) });
  const st = await runner.start({ target: { name: "t", path }, contract: s.contract, issue });
  assert.ok(st.ok);
  const run: Run = await st.finished;
  const calls = readFileSync(argsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]![calls[0]!.indexOf("--session-id") + 1], run.sessionId);
  assert.equal(calls[1]![calls[1]!.indexOf("--resume") + 1], run.sessionId);
  assert.match(calls[1]![1]!, /these checks failed:\n\n- envelope_matches_diff: claimed but not changed: src\/ghost\.ts/);
});

test("still wrong after the correction: the factory escalates, stashes leftovers, commits only the issue", async () => {
  const { run, path, phases } = await runWith("lie-dirty", "lie");
  assert.equal(run.status, "escalated");
  assert.deepEqual(phases, ["preflight:done", "agent:done", "stop-hook:done", "verify:failed", "correct:done", "stop-hook:done", "verify:failed", "escalate:done"]);
  assert.match(run.error!, /escalated by the factory: .*envelope_matches_diff/);

  const text = issueText(path);
  assert.match(text, /^Status: needs-info$/m);
  assert.match(text, /2026-10-07 — Escalated by the factory \(run .*\): the agent's work did not pass verification/);
  assert.match(text, /- envelope_matches_diff: claimed but not changed: src\/ghost\.ts/);
  assert.match(text, new RegExp(`stash "factory/${run.id}"`));

  assert.equal(gitOut(path, "status", "--porcelain"), "", "tree clean");
  assert.match(gitOut(path, "stash", "show", "--include-untracked", "--name-only", "stash@{0}"), /notes-left-behind\.txt/);
  const last = gitOut(path, "show", "--name-only", "--format=%s", "HEAD").split("\n").filter(Boolean);
  assert.deepEqual(last, [`chore(backlog): escalate ${ISSUE}`, ISSUE], "one commit touching only the issue");
  assert.equal(run.stash, `factory/${run.id}`);
});

test("a final message without a factory-result block is a failed check", async () => {
  const { run, gates } = await runWith("no-envelope", "tidy");
  assert.equal(gates(0).envelope_present, false);
  assert.equal(run.status, "done", "the correction supplied the block");
});

test("claiming done without doing anything fails commit and status, then escalates", async () => {
  const { run, gates } = await runWith("claim-only", "claim-only");
  assert.equal(gates(0).commit_exists, false);
  assert.equal(gates(0).status_is, false);
  assert.equal(run.status, "escalated");
});

test("a failing gate command fails gate_passes with its output", async () => {
  const { run, gates, trace } = await runWith("complete", "tidy", { gate: "echo 'tests: 3 failed'; exit 1" });
  assert.equal(gates(0).gate_passes, false);
  const g = trace.gateResults(run.id).find((x) => x.name === "gate_passes" && x.attempt === 0)!;
  assert.match(g.detail, /exited with 1\ntests: 3 failed/);
  assert.equal(run.status, "escalated");
});

test("an agent escalation that is complete is recorded as escalated, without correction", async () => {
  const { run, phases, gates } = await runWith("escalate");
  assert.equal(run.status, "escalated");
  assert.match(run.error!, /escalated by the agent: Which table should this use\?/);
  assert.deepEqual(phases, ["preflight:done", "agent:done", "stop-hook:done", "verify:done"]);
  assert.deepEqual(gates(0), { envelope_present: true, status_is: true, question_written: true, tree_clean: true });
});

test("a sloppy agent escalation (nothing committed, no question) is corrected", async () => {
  const { run, gates, phases } = await runWith("escalate-sloppy", "escalate-sloppy");
  assert.equal(gates(0).question_written, false);
  assert.equal(gates(0).tree_clean, false);
  assert.deepEqual(phases.slice(-4), ["correct:done", "stop-hook:done", "verify:failed", "escalate:done"]);
  assert.equal(run.status, "escalated");
});
