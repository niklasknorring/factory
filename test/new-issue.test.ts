import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { knownStatuses, parseContract, type TargetContract } from "../src/core/contract.ts";
import { issueFolder, parseIntake, planNewIssues, slugOf } from "../src/core/new-issue.ts";
import { withoutProposal } from "../src/core/triage-proposal.ts";

const FIX = join(import.meta.dirname, "fixtures/target");
const r = parseContract(readFileSync(join(FIX, "factory.config.json"), "utf8"));
if (!r.ok) throw new Error(r.errors.join("; "));
const contract = r.contract;
const statuses = knownStatuses(contract);
const withBacklog = (backlog: string): TargetContract => ({ ...contract, backlog });

const block = (o: unknown) => `Found it: the test reads a gitignored file.\n\n\`\`\`factory-intake\n${JSON.stringify(o, null, 2)}\n\`\`\`\n`;
const issue = { slug: "fixture-for-results", title: "Read the results from a fixture", status: "ready-for-agent", body: "Independent.\n\n## What\n\nX.\n\n## Acceptance\n\n- CI green\n" };

test("issueFolder: the wildcard folder segment is the feature", () => {
  assert.deepEqual(issueFolder(contract, "ci-failures"), { ok: true, dir: ".scratch/ci-failures/issues/" });
  assert.deepEqual(issueFolder(withBacklog("work/feat-*/*.md"), "feat-login"), { ok: true, dir: "work/feat-login/" });
  assert.match((issueFolder(withBacklog("work/feat-*/*.md"), "login") as any).error, /doesn't match "feat-\*"/);
  assert.deepEqual(issueFolder(withBacklog("issues/*.md"), "anything"), { ok: true, dir: "issues/" });
  assert.deepEqual(issueFolder(withBacklog("*.md"), "anything"), { ok: true, dir: "" });
  assert.match((issueFolder(withBacklog("*/*/issues/*.md"), "a") as any).error, /more than one wildcard folder/);
  assert.match((issueFolder(contract, "../escape") as any).error, /kebab-case/);
  assert.match((issueFolder(contract, "Has Spaces") as any).error, /kebab-case/);
});

test("planNewIssues: numbered after the folder's highest, status lines read back", () => {
  const p = planNewIssues({
    contract,
    feature: "alpha",
    newIssues: [issue, { ...issue, slug: "second", title: "Second", status: "done" }],
    today: "2026-10-08",
    siblings: ["01-a.md", "06-review-copy.md", "notes.md"],
  });
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual(p.files.map((f) => f.path), [".scratch/alpha/issues/07-fixture-for-results.md", ".scratch/alpha/issues/08-second.md"]);
  assert.equal(p.files[0]!.text, `# Read the results from a fixture\n\nStatus: ready-for-agent\n\n${issue.body}`);
  assert.match(p.files[1]!.text, /^Status: done \(2026-10-08\)$/m);

  const fresh = planNewIssues({ contract, feature: "new-feature", newIssues: [issue], today: "2026-10-08", siblings: [] });
  assert.ok(fresh.ok);
  assert.equal(fresh.files[0]!.path, ".scratch/new-feature/issues/01-fixture-for-results.md");
});

test("planNewIssues: a file name the glob wouldn't match is refused", () => {
  const p = planNewIssues({ contract: withBacklog(".scratch/*/issues/*.txt"), feature: "alpha", newIssues: [issue], today: "2026-10-08", siblings: [] });
  assert.equal(p.ok, false);
  assert.match((p as any).errors[0], /doesn't match the backlog pattern/);
});

test("parseIntake: none, valid, bad feature, bad issue, junk", () => {
  assert.equal(parseIntake("Which test fails?", statuses), null);

  const ok = parseIntake(block({ feature: "ci-failures", newIssues: [issue] }), statuses);
  assert.ok(ok?.ok);
  assert.equal(ok.proposal.feature, "ci-failures");
  assert.equal(ok.proposal.newIssues[0]!.slug, "fixture-for-results");
  assert.equal(withoutProposal(block({ feature: "x", newIssues: [] })), "Found it: the test reads a gitignored file.");

  const badFeature = parseIntake(block({ feature: "CI Failures", newIssues: [issue] }), statuses);
  assert.equal(badFeature?.ok, false);
  assert.match((badFeature as any).errors.join(), /feature must be/);

  const badIssue = parseIntake(block({ feature: "ci", newIssues: [{ ...issue, status: "shipped" }] }), statuses);
  assert.match((badIssue as any).errors.join(), /status must be one of/);

  const empty = parseIntake(block({ feature: "ci", newIssues: [] }), statuses);
  assert.match((empty as any).errors.join(), /at least one issue/);

  const junk = parseIntake("```factory-intake\n{ not json\n```", statuses);
  assert.match((junk as any).errors[0], /not valid JSON/);
});

test("slugOf: a title becomes a file-name slug", () => {
  assert.equal(slugOf("Fix the CI's flaky combos test!"), "fix-the-ci-s-flaky-combos-test");
  assert.equal(slugOf("Kärpät & Ässät logos"), "karpat-assat-logos");
  assert.equal(slugOf("!!!"), "");
});
