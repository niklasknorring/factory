import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEnvelope } from "../src/core/envelope.ts";

const block = (o: unknown) => "```factory-result\n" + JSON.stringify(o, null, 2) + "\n```";
const good = { issue: ".scratch/a/issues/01-x.md", outcome: "done", commit: "abc1234", filesChanged: ["app/x.ts"], checks: [{ command: "npm test", passed: true }], question: null };

test("parses the last block in a message", () => {
  const r = parseEnvelope(`Done.\n\n${block({ ...good, commit: "old" })}\n\nCorrected:\n\n${block(good)}\n`);
  assert.ok(r.ok);
  assert.equal(r.envelope.commit, "abc1234");
});

test("missing block, bad JSON and missing fields are each explained", () => {
  assert.match((parseEnvelope("All done!") as any).error, /no ```factory-result block/);
  assert.match((parseEnvelope("```factory-result\n{nope\n```") as any).error, /not valid JSON/);
  const r = parseEnvelope(block({ outcome: "finished", filesChanged: "x" }));
  assert.ok(!r.ok);
  assert.match(r.error, /issue must be/);
  assert.match(r.error, /outcome must be/);
  assert.match(r.error, /filesChanged must be/);
});

test("checks and question are optional", () => {
  const r = parseEnvelope(block({ issue: "i.md", outcome: "escalated", commit: null, filesChanged: [] }));
  assert.ok(r.ok);
  assert.deepEqual(r.envelope.checks, []);
  assert.equal(r.envelope.question, null);
});
