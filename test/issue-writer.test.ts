import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseContract } from "../src/core/contract.ts";
import { appendComment, commentsOf, setStatus } from "../src/core/issue-writer.ts";

const FIX = join(import.meta.dirname, "fixtures/target");
const r = parseContract(readFileSync(join(FIX, "factory.config.json"), "utf8"));
if (!r.ok) throw new Error(r.errors.join("; "));
const contract = r.contract;
const read = (p: string) => readFileSync(join(FIX, ".scratch", p), "utf8");

test("setStatus changes only the status line; everything else byte-identical", () => {
  const before = read("alpha/issues/02-notes.md"); // "Status: done (2026-09-21)" with Comments
  const after = setStatus(before, contract, "needs-info", "2026-10-07");
  assert.equal(after, before.replace("Status: done (2026-09-21)", "Status: needs-info"));
});

test("done gets the dated format", () => {
  const before = read("alpha/issues/01-annotation-anchor.md");
  const after = setStatus(before, contract, "done", "2026-10-07");
  assert.equal(after, before.replace("Status: ready-for-agent", "Status: done (2026-10-07)"));
});

test("a status quoted under Comments is never the one changed", () => {
  const before = read("alpha/issues/06-review-copy.md"); // quotes "Status: done (2026-09-30)" in Comments
  const after = setStatus(before, contract, "needs-info", "2026-10-07");
  assert.match(after, /^Status: needs-info$/m);
  assert.match(after, /^Status: done \(2026-09-30\)$/m, "the quote is untouched");
});

test("refuses a format that would not read back, and a file without a status line", () => {
  const bad = { ...contract, status: { ...contract.status, format: { plain: "State={status}", dated: "State={status}" } } };
  assert.throws(() => setStatus(read("alpha/issues/01-annotation-anchor.md"), bad, "needs-info", "2026-10-07"), /does not read back/);
  assert.throws(() => setStatus("# No status\n", contract, "done", "2026-10-07"), /no status line/);
});

test("appendComment adds under the existing heading, or creates it", () => {
  const withComments = appendComment(read("alpha/issues/02-notes.md"), contract, "Escalated by the factory.", "2026-10-07");
  assert.ok(withComments.endsWith("2026-09-21 — built in the first loop run.\n\n2026-10-07 — Escalated by the factory.\n"));
  assert.equal(withComments.match(/## Comments/g)!.length, 1);

  const without = appendComment(read("alpha/issues/03-notes-inbox-register-and-cli.md"), contract, "Question?", "2026-10-07");
  assert.ok(without.endsWith("Inbox.\n\n## Comments\n\n2026-10-07 — Question?\n"));
  assert.equal(commentsOf(without, contract), "2026-10-07 — Question?");
});

test("the contract rejects a status.format its pattern can't read back", () => {
  const raw = JSON.parse(readFileSync(join(FIX, "factory.config.json"), "utf8"));
  raw.status.format = { plain: "State: {status}" };
  const res = parseContract(JSON.stringify(raw));
  assert.ok(!res.ok);
  assert.match(res.errors.join(" "), /status\.format\.plain "State: \{status\}" does not read back/);
});

test("lastComment: from the last dated line to the end, plain or as a heading", async () => {
  const { lastComment } = await import("../src/core/issue-writer.ts");
  assert.equal(
    lastComment(read("beta/issues/02-needs-answer.md"), contract),
    "### 2026-10-06 — Escalated by the agent\n\nWhich table should notes live in: `Note` or `EntryNote`?",
  );
  assert.equal(lastComment(read("alpha/issues/02-notes.md"), contract), "2026-09-21 — built in the first loop run.");
  assert.equal(lastComment(read("alpha/issues/01-annotation-anchor.md"), contract), "");
});
