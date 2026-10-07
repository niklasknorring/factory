import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { knownStatuses, parseContract } from "../src/core/contract.ts";
import { foldDiff, lineDiff } from "../src/core/line-diff.ts";
import { parseProposal, planProposal, withoutProposal, type Proposal } from "../src/core/triage-proposal.ts";

const FIX = join(import.meta.dirname, "fixtures/target");
const r = parseContract(readFileSync(join(FIX, "factory.config.json"), "utf8"));
if (!r.ok) throw new Error(r.errors.join("; "));
const contract = r.contract;
const statuses = knownStatuses(contract);
const ISSUE = ".scratch/alpha/issues/06-review-copy.md";
const current = readFileSync(join(FIX, ISSUE), "utf8");
const siblings = ["01-annotation-anchor.md", "02-notes.md", "06-review-copy.md", "notes.md"];

const block = (o: unknown) => `Agreed.\n\n\`\`\`factory-triage\n${JSON.stringify(o, null, 2)}\n\`\`\`\n`;
const plan = (proposal: Proposal) => planProposal({ current, issuePath: ISSUE, contract, proposal, today: "2026-10-07", siblings });

test("parseProposal: none, a full proposal, and the prose without it", () => {
  assert.equal(parseProposal("Just talking.", statuses), null);
  const text = block({
    note: "Split the export out.",
    status: "ready-for-agent",
    body: "# T\n\nStatus: ready-for-human\n",
    newIssues: [{ slug: "export-csv", title: "Export as CSV", status: "needs-triage", body: "## What\n\nCSV." }],
  });
  const p = parseProposal(text, statuses);
  assert.ok(p?.ok);
  assert.equal(p.proposal.status, "ready-for-agent");
  assert.equal(p.proposal.newIssues[0]!.slug, "export-csv");
  assert.equal(withoutProposal(text), "Agreed.");
});

test("parseProposal: junk and partial blocks are errors, never a proposal", () => {
  const bad = (o: unknown) => {
    const p = parseProposal(typeof o === "string" ? `\`\`\`factory-triage\n${o}\n\`\`\`` : block(o), statuses);
    assert.ok(p && !p.ok, JSON.stringify(o));
    return p.errors.join("; ");
  };
  assert.match(bad("{ not json"), /not valid JSON/);
  assert.match(bad([]), /JSON object/);
  assert.match(bad({ status: "done" }), /note/);
  assert.match(bad({ note: "x", status: "shipped" }), /status must be one of/);
  assert.match(bad({ note: "x", newIssues: [{ slug: "Bad Slug", title: "t", status: "done", body: "" }] }), /kebab-case/);
  assert.match(bad({ note: "x", newIssues: [{ slug: "ok", title: "two\nlines", status: "nope", body: "" }] }), /one line.*status must/);
  assert.match(bad({ note: "x", newIssues: "one" }), /must be a list/);
});

test("planProposal: a note alone adds one dated comment", () => {
  const p = plan({ note: "Copy is fine as is.", newIssues: [] });
  assert.ok(p.ok);
  assert.equal(p.issueText, current.trimEnd() + "\n\n2026-10-07 — Triage chat: Copy is fine as is.\n");
  assert.deepEqual(p.newFiles, []);
});

test("planProposal: a body edit keeps the current status line and the Comments byte for byte", () => {
  const body = "# Review the Swedish copy\n\nStatus: done\n\nPRD §4. Independent.\n\n## What\n\nRead every screen.\n\n## Decisions (2026-10-07)\n\n- Only the review screens.\n";
  const p = plan({ note: "Scoped to review screens.", status: "ready-for-agent", body, newIssues: [] });
  assert.ok(p.ok, JSON.stringify(p));
  assert.match(p.issueText, /^Status: ready-for-agent$/m, "status comes from `status`, not from the body");
  assert.match(p.issueText, /## Decisions \(2026-10-07\)\n\n- Only the review screens\.\n\n## Comments\n/);
  const comments = current.slice(current.indexOf("## Comments")).trimEnd();
  assert.ok(p.issueText.includes(comments), "old comments intact");
  assert.ok(p.issueText.endsWith("2026-10-07 — Triage chat: Scoped to review screens.\n"));
});

test("planProposal: body edits may not carry comments or drop the status line", () => {
  const p1 = plan({ note: "x", body: "# T\n\nStatus: ready-for-human\n\n## Comments\n\nsneaky\n", newIssues: [] });
  assert.ok(!p1.ok && /stop before/.test(p1.errors.join()));
  const p2 = plan({ note: "x", body: "# T\n\nNo status here.\n", newIssues: [] });
  assert.ok(!p2.ok && /status line/.test(p2.errors.join()));
});

test("planProposal: new issues get the next free number in this folder and are named in the comment", () => {
  const p = plan({
    note: "Split.",
    newIssues: [
      { slug: "export-csv", title: "Export as CSV", status: "needs-triage", body: "## What\n\nCSV.\n" },
      { slug: "export-pdf", title: "Export as PDF", status: "done", body: "" },
    ],
  });
  assert.ok(p.ok, JSON.stringify(p));
  assert.deepEqual(
    p.newFiles.map((f) => f.path),
    [".scratch/alpha/issues/07-export-csv.md", ".scratch/alpha/issues/08-export-pdf.md"],
  );
  assert.equal(p.newFiles[0]!.text, "# Export as CSV\n\nStatus: needs-triage\n\n## What\n\nCSV.\n");
  assert.equal(p.newFiles[1]!.text, "# Export as PDF\n\nStatus: done (2026-10-07)\n");
  assert.ok(p.issueText.endsWith("Triage chat: Split.\n\nNew issues: 07-export-csv.md, 08-export-pdf.md.\n"));
});

test("lineDiff and foldDiff", () => {
  const d = lineDiff("a\nb\nc\nd\ne\nf\ng\nh", "a\nb\nC\nd\ne\nf\ng\nh\ni");
  assert.deepEqual(
    d.filter((l) => l.op !== "same"),
    [
      { op: "del", text: "c" },
      { op: "add", text: "C" },
      { op: "add", text: "i" },
    ],
  );
  const hunks = foldDiff(d, 1);
  assert.deepEqual(
    hunks.map((h) => ("folded" in h ? h.folded : h.lines.length)),
    [1, 4, 3, 2],
  );
});
