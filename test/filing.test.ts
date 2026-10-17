import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseContract, type TargetContract } from "../src/core/contract.ts";
import { planFiling, type FilingPart } from "../src/core/filing.ts";
import { parseIntake } from "../src/core/new-issue.ts";
import type { NewIssue } from "../src/core/triage-proposal.ts";

const raw = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/target/factory.config.json"), "utf8"));
const contractWith = (extra: object) => {
  const r = parseContract(JSON.stringify({ ...raw, ...extra }));
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.contract;
};
const link = { blockedStatus: "blocked", blockedByLine: "Blocked by {path}" };
const withBlocked = { status: { ...raw.status, neverPick: [...raw.status.neverPick, "blocked"] } };
const linked = contractWith({ ...withBlocked, crossLink: link });
const plain = contractWith({});

const issue = (slug: string, more: Partial<NewIssue> = {}): NewIssue => ({ slug, title: `Do ${slug}`, status: "ready-for-agent", body: "Independent.\n\n## Acceptance\n\n- ok\n", ...more });
const part = (target: string, contract: TargetContract, newIssues: NewIssue[], o: Partial<FilingPart> = {}): FilingPart => ({
  target,
  root: `/work/code/${target}`,
  contract,
  feature: "cms-integration",
  newIssues,
  siblings: [],
  ...o,
});
const plan = (parts: FilingPart[]) => planFiling({ parts, today: "2026-10-17" });

test("each target numbers and words its own issues; nothing crosses over without blockedBy", () => {
  const p = plan([part("family-tree", plain, [issue("a")], { siblings: ["03-x.md"] }), part("tree-cms", plain, [issue("b"), issue("c")])]);
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual(p.parts.map((x) => [x.target, x.files.map((f) => f.path)]), [
    ["family-tree", [".scratch/cms-integration/issues/04-a.md"]],
    ["tree-cms", [".scratch/cms-integration/issues/01-b.md", ".scratch/cms-integration/issues/02-c.md"]],
  ]);
});

test("blockedBy becomes the waiting target's status and line, with a path relative to its root", () => {
  const p = plan([
    part("family-tree", linked, [issue("show-ids", { blockedBy: [{ target: "tree-cms", slug: "export-ids" }] })]),
    part("tree-cms", linked, [issue("export-ids")], { siblings: ["07-old.md"] }),
  ]);
  assert.ok(p.ok, JSON.stringify(p));
  const waiting = p.parts[0]!.files[0]!.text;
  assert.equal(waiting, "# Do show-ids\n\nStatus: blocked\n\nBlocked by ../tree-cms/.scratch/cms-integration/issues/08-export-ids.md\n\nIndependent.\n\n## Acceptance\n\n- ok\n");
  assert.match(p.parts[1]!.files[0]!.text, /^Status: ready-for-agent$/m, "the blocker is untouched");
});

test("several blockers get one line each; the status the agent chose is replaced", () => {
  const p = plan([
    part("a", linked, [issue("x", { status: "needs-triage", blockedBy: [{ target: "b", slug: "one" }, { target: "c", slug: "two" }] })]),
    part("b", linked, [issue("one")]),
    part("c", linked, [issue("two")]),
  ]);
  assert.ok(p.ok, JSON.stringify(p));
  assert.match(p.parts[0]!.files[0]!.text, /Status: blocked\n\nBlocked by ..\/b\/.*01-one\.md\nBlocked by ..\/c\/.*01-two\.md\n\nIndependent/);
});

test("refused: no crossLink, a blocker that isn't filed, a block inside one target, a cycle", () => {
  const noLink = plan([part("a", plain, [issue("x", { blockedBy: [{ target: "b", slug: "y" }] })]), part("b", linked, [issue("y")])]);
  assert.equal(noLink.ok, false);
  assert.match((noLink as any).errors[0], /^a: "x" waits on another target, but this target's factory.config.json has no "crossLink"/);

  const missing = plan([part("a", linked, [issue("x", { blockedBy: [{ target: "b", slug: "nope" }] })]), part("b", linked, [issue("y")])]);
  assert.match((missing as any).errors[0], /blocked by b\/nope, which is not among the issues being filed/);

  const own = plan([part("a", linked, [issue("x", { blockedBy: [{ target: "a", slug: "y" }] }), issue("y")])]);
  assert.match((own as any).errors[0], /own target; use "Depends on"/);

  const loop = plan([
    part("a", linked, [issue("x", { blockedBy: [{ target: "b", slug: "y" }] })]),
    part("b", linked, [issue("y", { blockedBy: [{ target: "a", slug: "x" }] })]),
  ]);
  assert.match((loop as any).errors[0], /wait on each other: a\/x → b\/y → a\/x/);
});

test("a problem in one target is reported with its name, and nothing is planned", () => {
  const p = plan([part("a", plain, [issue("x")]), part("b", plain, [issue("y")], { feature: "no way" })]);
  assert.equal(p.ok, false);
  assert.match((p as any).errors[0], /^b: /);
});

test("parseIntake: parts for other targets, own part optional, statuses checked per target", () => {
  const block = (o: unknown) => `Text\n\n\`\`\`factory-intake\n${JSON.stringify(o)}\n\`\`\``;
  const statuses = ["ready-for-agent", "needs-triage"];
  const ok = parseIntake(block({ feature: "f", newIssues: [issue("a")], also: [{ target: "tree-cms", feature: "g", newIssues: [issue("b", { blockedBy: [{ target: "family-tree", slug: "a" }] })] }] }), statuses);
  assert.ok(ok?.ok);
  assert.deepEqual(ok.proposal.also.map((p) => [p.target, p.feature, p.newIssues[0]!.blockedBy]), [["tree-cms", "g", [{ target: "family-tree", slug: "a" }]]]);

  const onlyElsewhere = parseIntake(block({ also: [{ target: "tree-cms", feature: "g", newIssues: [issue("b")] }] }), statuses);
  assert.ok(onlyElsewhere?.ok);
  assert.deepEqual([onlyElsewhere.proposal.feature, onlyElsewhere.proposal.newIssues], ["", []]);

  const theirStatus = { ...issue("b"), status: "shipped" };
  const own = parseIntake(block({ feature: "f", newIssues: [issue("a")], also: [{ target: "t", feature: "g", newIssues: [theirStatus] }] }), statuses);
  assert.equal(own?.ok, false, "judged by the draft's own statuses without a lookup");
  const theirs = parseIntake(block({ feature: "f", newIssues: [issue("a")], also: [{ target: "t", feature: "g", newIssues: [theirStatus] }] }), statuses, (t) => (t === "t" ? ["shipped"] : undefined));
  assert.ok(theirs?.ok, "judged by the other target's statuses with one");

  for (const [what, o, re] of [
    ["same target twice", { feature: "f", newIssues: [issue("a")], also: [{ target: "t", feature: "g", newIssues: [issue("b")] }, { target: "t", feature: "g", newIssues: [issue("c")] }] }, /appears twice/],
    ["empty part", { feature: "f", newIssues: [issue("a")], also: [{ target: "t", feature: "g", newIssues: [] }] }, /must hold at least one issue/],
    ["bad folder", { feature: "f", newIssues: [issue("a")], also: [{ target: "t", feature: "No", newIssues: [issue("b")] }] }, /also\[0\]\.feature must be/],
    ["bad blockedBy", { feature: "f", newIssues: [{ ...issue("a"), blockedBy: ["x"] }] }, /blockedBy must be a list/],
    ["nothing at all", { also: [] }, /feature must be|newIssues must hold/],
  ] as const) {
    const r = parseIntake(block(o), statuses);
    assert.equal(r?.ok, false, what);
    assert.match((r as any).errors.join("; "), re, what);
  }
});

test("contract crossLink: parsed, and refused when it could never be written back or picked", () => {
  assert.deepEqual(linked.crossLink, link);
  assert.equal(plain.crossLink, undefined);
  const bad = (crossLink: object, ...extra: object[]) => {
    const r = parseContract(JSON.stringify({ ...raw, ...Object.assign({}, ...extra), crossLink }));
    return r.ok ? [] : r.errors;
  };
  assert.match(bad({ blockedStatus: "blocked", blockedByLine: "Blocked by {path}" }).join(), /must be in status.neverPick/, "a status the loop could pick");
  assert.match(bad({ blockedStatus: "blocked", blockedByLine: "Blocked by" }, withBlocked).join(), /must contain \{path\}/);
  assert.match(bad({ blockedStatus: "blocked", blockedByLine: "a {path}\nb" }, withBlocked).join(), /one line/);
});
