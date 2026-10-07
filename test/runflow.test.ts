import { test } from "node:test";
import assert from "node:assert/strict";
import { correctionPrompt, nextStep } from "../src/core/runflow.ts";

test("decision table after verification", () => {
  const cases: [Parameters<typeof nextStep>[0], ReturnType<typeof nextStep>][] = [
    [{ verified: true, outcome: "done", corrections: 0 }, { do: "record", status: "done" }],
    [{ verified: true, outcome: "done", corrections: 1 }, { do: "record", status: "done" }],
    [{ verified: true, outcome: "escalated", corrections: 0 }, { do: "record", status: "escalated" }],
    [{ verified: false, outcome: "done", corrections: 0 }, { do: "correct" }],
    [{ verified: false, outcome: "escalated", corrections: 0 }, { do: "correct" }],
    [{ verified: false, outcome: null, corrections: 0 }, { do: "correct" }],
    [{ verified: false, outcome: "done", corrections: 1 }, { do: "escalate" }],
    [{ verified: false, outcome: null, corrections: 1 }, { do: "escalate" }],
    // A pass without an envelope can't happen (envelope_present is a gate), but must not record.
    [{ verified: true, outcome: null, corrections: 1 }, { do: "escalate" }],
  ];
  for (const [facts, want] of cases) assert.deepEqual(nextStep(facts), want, JSON.stringify(facts));
});

test("the correction prompt names every failed check", () => {
  const p = correctionPrompt(".scratch/a/issues/01-x.md", [
    { name: "commit_exists", passed: false, detail: "HEAD did not move" },
    { name: "gate_passes", passed: false, detail: "exit 1" },
  ]);
  assert.match(p, /- commit_exists: HEAD did not move\n- gate_passes: exit 1/);
  assert.match(p, /factory-result/);
});
