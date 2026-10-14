import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseStreamLine, toolSummary } from "../src/agents/claude.ts";

const lines = readFileSync(join(import.meta.dirname, "fixtures/streams/read-title.jsonl"), "utf8").trim().split("\n");

test("a recorded run parses into init, hooks, tool call, result and final text", () => {
  const events = lines.flatMap(parseStreamLine);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["hook", "hook", "other", "init", "tool_use", "tool_result", "text", "result"],
  );
  const init = events.find((e) => e.kind === "init");
  assert.deepEqual(init, { kind: "init", sessionId: "11111111-1111-4111-8111-111111111111", model: "claude-opus-5-5", permissionMode: "default" });
  assert.deepEqual(events.find((e) => e.kind === "tool_use"), { kind: "tool_use", id: "toolu_1", name: "Read", summary: "/target/issue.md" });
  const result = events.find((e) => e.kind === "result");
  assert.ok(result && result.kind === "result");
  assert.equal(result.ok, true);
  assert.deepEqual(result.usage, { amount: 0.3302604, unit: "usd" });
  assert.equal(result.turns, 2);
  assert.match(result.text, /Probe/);
  assert.deepEqual(result.permissionDenials, []);
});

test("permission denials in the result are kept with a readable summary", () => {
  // Shape recorded from claude 2.1.292 refusing an unapproved Bash call in -p mode.
  const [r] = parseStreamLine(
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "s",
      result: "Not allowed.",
      permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "touch x", description: "probe" } }],
    }),
  );
  assert.ok(r?.kind === "result");
  assert.deepEqual(r.permissionDenials, [{ tool: "Bash", summary: "touch x" }]);
});

test("an error result is not ok", () => {
  const [r] = parseStreamLine(JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, session_id: "s" }));
  assert.ok(r?.kind === "result" && r.ok === false && r.subtype === "error_max_budget_usd" && r.usage === null);
});

test("garbage and unknown events are kept as other, never thrown", () => {
  assert.deepEqual(parseStreamLine("not json"), [{ kind: "other", type: "unparseable" }]);
  assert.deepEqual(parseStreamLine(`{"type":"stream_event"}`), [{ kind: "other", type: "stream_event" }]);
  assert.deepEqual(parseStreamLine(`{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"…"}]}}`), [{ kind: "thinking" }]);
});

test("tool summaries pick the field a person recognises, and clip long ones", () => {
  assert.equal(toolSummary("Bash", { command: "npm run gate:app", description: "x" }), "npm run gate:app");
  assert.equal(toolSummary("Edit", { file_path: "app/x.ts", old_string: "a", new_string: "b" }), "app/x.ts");
  assert.equal(toolSummary("Grep", { pattern: "Status:" }), "Status:");
  assert.equal(toolSummary("Skill", { skill: "tdd" }), "tdd");
  assert.equal(toolSummary("Mystery", { a: 1 }), `{"a":1}`);
  assert.ok(toolSummary("Bash", { command: "x".repeat(1000) }).length <= 401);
});

test("tool results with content arrays are flattened to text", () => {
  const [r] = parseStreamLine(
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: [{ type: "text", text: "boom" }, { type: "image" }] }] } }),
  );
  assert.deepEqual(r, { kind: "tool_result", toolUseId: "t", isError: true, summary: "boom\n[image]" });
});
