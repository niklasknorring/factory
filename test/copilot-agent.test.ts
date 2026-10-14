import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { copilotAdapter, copilotParser } from "../src/agents/copilot.ts";
import type { AgentEvent } from "../src/agents/events.ts";
import { parseContract, type LoopSpec } from "../src/core/contract.ts";

const SID = "11111111-1111-4111-8111-111111111111";
const replay = (name: string): AgentEvent[] => {
  const parse = copilotParser(SID);
  return readFileSync(join(import.meta.dirname, "fixtures/streams", `${name}.jsonl`), "utf8").trim().split("\n").flatMap(parse);
};
const result = (events: AgentEvent[]) => {
  const r = events.find((e) => e.kind === "result");
  assert.ok(r?.kind === "result");
  return r;
};

test("a recorded Copilot run parses into init, tool call, result, final text and premium requests", () => {
  const events = replay("copilot-ls");
  assert.deepEqual(
    events.filter((e) => e.kind !== "other" && e.kind !== "thinking").map((e) => e.kind),
    ["init", "tool_use", "tool_result", "text", "result"],
  );
  assert.deepEqual(events.find((e) => e.kind === "init"), { kind: "init", sessionId: SID, model: "claude-haiku-4.5", permissionMode: "" });
  const use = events.find((e) => e.kind === "tool_use");
  assert.ok(use?.kind === "tool_use" && use.name === "bash" && use.summary === "ls");
  const r = result(events);
  assert.equal(r.ok, true);
  assert.equal(r.sessionId, SID);
  assert.deepEqual(r.usage, { amount: 0.33, unit: "premium-requests" });
  assert.equal(r.turns, 2);
  assert.equal(r.text, "DONE");
  assert.deepEqual(r.permissionDenials, []);
});

test("refused calls become permission denials named by the tool that asked", () => {
  const r = result(replay("copilot-denied"));
  assert.equal(r.ok, true, "a refusal doesn't end the run");
  assert.deepEqual(r.permissionDenials, [
    { tool: "create", summary: "/work/target/notes.txt" },
    { tool: "bash", summary: "git add notes.txt && npm --version" },
  ]);
});

test("a skill invoked as a slash command shows as a skill tool call", () => {
  const events = replay("copilot-skill");
  assert.ok(events.some((e) => e.kind === "tool_use" && e.name === "skill" && e.summary === "hello"));
  assert.match(result(events).text, /banana/);
});

test("a resumed session parses like a new one", () => {
  assert.equal(result(replay("copilot-resume")).text, "DONE");
});

test("a failed exit code is not ok, and garbage is kept as other", () => {
  const parse = copilotParser(SID);
  const [r] = parse(JSON.stringify({ type: "result", sessionId: SID, exitCode: 1, usage: {} }));
  assert.ok(r?.kind === "result" && !r.ok && r.subtype === "exit 1" && r.usage === null);
  assert.deepEqual(parse("not json"), [{ kind: "other", type: "unparseable" }]);
  assert.deepEqual(parse(`{"type":"assistant.message_delta","data":{}}`), []);
  assert.deepEqual(parse(`{"type":"session.something_new","data":{}}`), [{ kind: "other", type: "session.something_new" }]);
});

test("launch arguments: JSON output, one session id for start and resume, no questions, attachments", () => {
  const args = copilotAdapter.args({ prompt: "/issue-loop x.md", sessionId: SID, resume: true, attachments: ["/i/a.png"] });
  assert.deepEqual(args.slice(0, 6), ["-p", "/issue-loop x.md", "--output-format", "json", "--session-id", SID]);
  assert.ok(args.includes("--no-ask-user") && args.includes("--no-auto-update") && args.includes("--no-remote"));
  assert.deepEqual(args.slice(-2), ["--attachment", "/i/a.png"]);
  assert.ok(!args.some((a) => /allow-all|yolo/.test(a)), "never turns permission checks off");
});

const loop = (o: Partial<LoopSpec>): LoopSpec => ({ agent: "copilot", command: "/issue-loop {path}", gate: "true", timeoutSeconds: 60, stallSeconds: 600, ...o });

test("loop options become --allow-tool / --deny-tool in = form, plus model and effort", () => {
  assert.deepEqual(copilotAdapter.loopFlags(loop({ allowedTools: ["shell(npm run:*)", "write"], disallowedTools: ["shell(git push)"], model: "gpt-5.2", effort: "high" })), [
    "--allow-tool=shell(npm run:*)",
    "--allow-tool=write",
    "--deny-tool=shell(git push)",
    "--model",
    "gpt-5.2",
    "--effort",
    "high",
  ]);
});

test("chat flags deny writes, hide the edit tools, keep MCP servers out and read the images folder", () => {
  const f = copilotAdapter.chatFlags({ readDirs: ["/data/chat-images"] });
  assert.ok(f.includes("--deny-tool=write") && f.includes("--excluded-tools=create") && f.includes("--excluded-tools=edit"));
  assert.ok(f.includes("--disable-builtin-mcps"));
  assert.ok(f.includes("--allow-tool=shell(git log)"));
  assert.ok(!f.some((a) => /allow-all-tools|yolo|--allow-all$/.test(a)));
  assert.deepEqual(f.slice(-2), ["--add-dir", "/data/chat-images"]);
});

test("a contract refuses Claude-only options and Claude patterns in a Copilot loop", () => {
  const c = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/target/factory.config.json"), "utf8"));
  Object.assign(c.loops.issue, {
    agent: "copilot",
    maxBudgetUsd: 2,
    permissionMode: "acceptEdits",
    settingSources: ["project"],
    allowedTools: ["Bash(npm run *)", "shell(npm run:*)", "not a pattern"],
    effort: "turbo",
  });
  const r = parseContract(JSON.stringify(c));
  assert.ok(!r.ok);
  const e = r.errors.join("\n");
  assert.match(e, /maxBudgetUsd is not supported by GitHub Copilot CLI/);
  assert.match(e, /permissionMode is not supported/);
  assert.match(e, /settingSources is not supported/);
  assert.match(e, /"Bash\(npm run \*\)" is a Claude Code pattern/);
  assert.match(e, /"not a pattern" is not a permission pattern/);
  assert.match(e, /effort must be one of none, low/);
  assert.doesNotMatch(e, /"shell\(npm run:\*\)"/, "a Copilot pattern passes");
});
