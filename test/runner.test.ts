import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planBacklog, readBacklog } from "../src/core/backlog.ts";
import { loadContract } from "../src/core/contract.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Runner } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { EventBus, type FactoryEvent } from "../src/server/events.ts";

const FIX = join(import.meta.dirname, "fixtures");
const TARGET = { name: "fixture", path: join(FIX, "target") };
const TRANSCRIPT = join(FIX, "streams/read-title.jsonl");
const FAKE = join(FIX, "fake-claude.mjs");

const s = loadContract(TARGET.path);
if (s.state !== "valid") throw new Error("fixture contract invalid");
const contract = s.contract;
const b = readBacklog(TARGET.path, contract);
if (!b.ok) throw new Error(b.errors.join("; "));
const issue = planBacklog(b.issues, contract).issues.find((i) => i.path === ".scratch/beta/issues/01-first.md")!;

function setup(env: Record<string, string>, command = [process.execPath, FAKE]) {
  Object.assign(process.env, { FAKE_TRANSCRIPT: TRANSCRIPT, FAKE_DELAY_MS: "0", FAKE_EXIT: "0" }, env);
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-runner-")));
  const bus = new EventBus();
  const seen: FactoryEvent[] = [];
  bus.subscribe((e) => seen.push(e));
  return { trace, bus, seen, runner: new Runner({ trace, executor: localExecutor(command), bus }) };
}

test("a run stores the run, its agent phase and every event; raw stream kept verbatim", async () => {
  const argsFile = join(mkdtempSync(join(tmpdir(), "factory-args-")), "args.json");
  const { trace, seen, runner } = setup({ FAKE_ARGS_FILE: argsFile });
  const { run, finished } = runner.start({ target: TARGET, contract, issue });
  assert.equal(run.status, "running");
  assert.ok(runner.isActive("fixture"));

  const done = await finished;
  assert.equal(done.status, "done");
  assert.equal(done.costUsd, 0.3302604);
  assert.equal(done.turns, 2);
  assert.equal(done.error, null);
  assert.ok(!runner.isActive("fixture"));

  const { argv, cwd } = JSON.parse(readFileSync(argsFile, "utf8"));
  assert.deepEqual(argv.slice(0, 2), ["-p", "/issue-loop .scratch/beta/issues/01-first.md"]);
  assert.equal(argv[argv.indexOf("--session-id") + 1], run.sessionId);
  assert.ok(argv.includes("stream-json") && argv.includes("--verbose"));
  assert.equal(cwd, TARGET.path);

  const expectedRaw = readFileSync(TRANSCRIPT, "utf8").replaceAll("11111111-1111-4111-8111-111111111111", run.sessionId);
  assert.equal(readFileSync(trace.rawPath(run.id), "utf8"), expectedRaw);

  const phases = trace.phases(run.id);
  assert.deepEqual(phases.map((p) => [p.name, p.status]), [["agent", "done"]]);
  const events = trace.events(run.id);
  assert.deepEqual(events.map((e) => e.event.kind), ["hook", "hook", "other", "init", "tool_use", "tool_result", "text", "result"]);
  assert.ok(events.every((e) => e.phaseId === phases[0]!.id));
  assert.deepEqual(trace.events(run.id, events[5]!.id).map((e) => e.event.kind), ["text", "result"], "cursor read");

  assert.ok(seen.some((e) => e.type === "run-changed" && e.runId === run.id));
});

test("a non-zero exit fails the run with the reason", async () => {
  const { runner } = setup({ FAKE_EXIT: "2" });
  const run = await runner.start({ target: TARGET, contract, issue }).finished;
  assert.equal(run.status, "failed");
  assert.match(run.error!, /exited with code 2: fake failure/);
});

test("a missing claude binary fails the run instead of crashing the server", async () => {
  const { runner, trace } = setup({}, ["/no/such/claude-binary"]);
  const run = await runner.start({ target: TARGET, contract, issue }).finished;
  assert.equal(run.status, "failed");
  assert.match(run.error!, /could not start the agent/);
  assert.deepEqual(trace.phases(run.id).map((p) => p.status), ["failed"]);
});

test("only one run per target at a time", async () => {
  const { runner } = setup({ FAKE_DELAY_MS: "20" });
  const first = runner.start({ target: TARGET, contract, issue });
  assert.throws(() => runner.start({ target: TARGET, contract, issue }), /already active on fixture/);
  await first.finished;
  await runner.start({ target: TARGET, contract, issue }).finished;
});
