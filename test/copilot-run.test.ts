import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planBacklog, readBacklog } from "../src/core/backlog.ts";
import { loadContract } from "../src/core/contract.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { Runner, type RunnerDeps } from "../src/driver/runner.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { editContract, FIX, gitTarget } from "./helpers.ts";

const ISSUE = ".scratch/beta/issues/01-first.md";
const FAKE = join(FIX, "fake-claude.mjs");

function setup(verify: RunnerDeps["verify"]) {
  for (const k of ["FAKE_HANG", "FAKE_PID_FILE", "FAKE_IGNORE_TERM", "FAKE_TAIL_MS"]) delete process.env[k];
  const argsFile = join(mkdtempSync(join(tmpdir(), "factory-args-")), "args.json");
  Object.assign(process.env, { FAKE_TRANSCRIPT: join(FIX, "streams/copilot-ls.jsonl"), FAKE_DELAY_MS: "0", FAKE_EXIT: "0", FAKE_ARGS_FILE: argsFile });
  const path = gitTarget();
  editContract(path, (c) => {
    c.loops.issue.agent = "copilot";
    c.loops.issue.allowedTools = ["shell(npm run:*)", "write"];
    c.loops.issue.model = "gpt-5.2";
  });
  const s = loadContract(path);
  if (s.state !== "valid") throw new Error(s.state === "invalid" ? s.errors.join("; ") : "missing");
  const b = readBacklog(path, s.contract);
  if (!b.ok) throw new Error(b.errors.join("; "));
  const issue = planBacklog(b.issues, s.contract).issues.find((i) => i.path === ISSUE)!;
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-runner-")));
  // Only the copilot command is set: a loop on Copilot must not start Claude.
  const runner = new Runner({ trace, executor: localExecutor({ copilot: [process.execPath, FAKE], claude: ["/no/such/claude"] }), verify });
  const args = () => JSON.parse(readFileSync(argsFile, "utf8")).argv as string[];
  return { trace, args, start: () => runner.start({ target: { name: "t", path }, contract: s.contract, issue }) };
}

const pass: RunnerDeps["verify"] = async () => ({
  results: [{ name: "stub", passed: true, detail: "" }],
  envelope: { issue: ISSUE, outcome: "done", commit: null, filesChanged: [], checks: [], question: null },
});

test("a loop on Copilot runs with Copilot's flags, stores its events and counts premium requests", async () => {
  const { trace, args, start } = setup(pass);
  const st = await start();
  assert.ok(st.ok, st.ok ? "" : st.reasons.join("; "));
  const run = await st.finished;
  assert.equal(run.status, "done", run.error ?? "");
  assert.equal(run.agent, "copilot");
  assert.deepEqual(run.usage, { amount: 0.33, unit: "premium-requests" });
  assert.equal(run.turns, 2);

  const a = args();
  assert.deepEqual(a.slice(0, 6), ["-p", `/issue-loop ${ISSUE}`, "--output-format", "json", "--session-id", run.sessionId]);
  assert.ok(a.includes("--allow-tool=shell(npm run:*)") && a.includes("--allow-tool=write"));
  assert.deepEqual(a.slice(a.indexOf("--model"), a.indexOf("--model") + 2), ["--model", "gpt-5.2"]);
  assert.ok(!a.includes("--verbose") && !a.includes("--resume"), "no Claude flags");

  // No Stop hook phase: Copilot exits right after its result.
  assert.deepEqual(trace.phases(run.id).map((p) => p.name), ["preflight", "agent", "verify"]);
  const kinds = trace.events(run.id).map((e) => e.event.kind);
  assert.ok(kinds.includes("init") && kinds.includes("tool_use") && kinds.includes("result"));
});

test("a correction resumes the same Copilot session, and usage adds up over both", async () => {
  let calls = 0;
  const failThenPass: RunnerDeps["verify"] = async (v) => {
    calls++;
    if (calls === 1) return { results: [{ name: "gate", passed: false, detail: "npm run gate failed" }], envelope: null };
    return pass(v);
  };
  const { args, start } = setup(failThenPass);
  const st = await start();
  assert.ok(st.ok);
  const run = await st.finished;
  assert.equal(run.status, "done", run.error ?? "");
  const a = args();
  assert.equal(a[a.indexOf("--session-id") + 1], run.sessionId, "the correction continues the run's session");
  assert.match(a[a.indexOf("-p") + 1]!, /gate/);
  assert.ok(run.usage?.unit === "premium-requests" && Math.abs(run.usage.amount - 0.66) < 1e-9);
});

test("a permission-blocked escalation records the agent's question without an impossible correction", async () => {
  const path = gitTarget();
  editContract(path, (c) => { c.loops.issue.agent = "copilot"; });
  const contract = loadContract(path);
  assert.equal(contract.state, "valid");
  if (contract.state !== "valid") throw new Error("invalid fixture contract");
  const backlog = readBacklog(path, contract.contract);
  assert.ok(backlog.ok);
  const issue = planBacklog(backlog.issues, contract.contract).issues.find((i) => i.path === ISSUE)!;
  const question = "File edits were denied in this non-interactive session. Approve write access before retrying.";
  const reply = `\`\`\`factory-result\n${JSON.stringify({
    issue: ISSUE, outcome: "escalated", commit: null, filesChanged: [], checks: [], question,
  })}\n\`\`\``;
  const transcript = join(mkdtempSync(join(tmpdir(), "factory-copilot-denied-")), "events.jsonl");
  writeFileSync(transcript, [
    { type: "assistant.message", data: { content: "", toolRequests: [{ toolCallId: "c1", name: "edit", arguments: { path: ISSUE } }] } },
    { type: "tool.execution_complete", data: { toolCallId: "c1", success: false, error: { code: "denied", message: "no interactive user response" } } },
    { type: "assistant.message", data: { content: reply, toolRequests: [] } },
    { type: "result", exitCode: 0, usage: { premiumRequests: 1 } },
  ].map((line) => JSON.stringify(line)).join("\n"));
  Object.assign(process.env, { FAKE_TRANSCRIPT: transcript, FAKE_DELAY_MS: "0", FAKE_EXIT: "0" });
  const trace = new TraceStore(mkdtempSync(join(tmpdir(), "factory-runner-")));
  const runner = new Runner({ trace, executor: localExecutor({ copilot: [process.execPath, FAKE] }), today: () => "2026-10-07" });
  const started = await runner.start({ target: { name: "t", path }, contract: contract.contract, issue });
  assert.ok(started.ok);
  const run = await started.finished;
  assert.equal(run.status, "escalated");
  assert.deepEqual(trace.phases(run.id).map((phase) => phase.name), ["preflight", "agent", "verify", "escalate"]);
  assert.match(run.error!, /permission/i);
  assert.ok(readFileSync(join(path, ISSUE), "utf8").includes(question));
});
