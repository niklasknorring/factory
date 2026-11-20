import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTRACT_FILE, parseContract, type TargetContract } from "../src/core/contract.ts";
import { planBacklog, readBacklog, type Issue } from "../src/core/backlog.ts";
import { expandGlob } from "../src/core/glob.ts";

const ROOT = join(import.meta.dirname, "fixtures/target");
const r = parseContract(readFileSync(join(ROOT, CONTRACT_FILE), "utf8"));
if (!r.ok) throw new Error(r.errors.join("; "));
const contract: TargetContract = r.contract;

const read = () => {
  const b = readBacklog(ROOT, contract);
  assert.ok(b.ok, b.ok ? "" : b.errors.join("; "));
  return b.issues;
};
const byPath = (issues: Issue[], path: string) => {
  const i = issues.find((x) => x.path === `.scratch/${path}`);
  assert.ok(i, `no issue ${path}`);
  return i;
};

test("glob: one segment per *, directory wildcards captured, sorted", () => {
  const m = expandGlob(ROOT, ".scratch/*/issues/*.md");
  assert.equal(m.length, 10);
  assert.deepEqual(m[0], { path: ".scratch/alpha/issues/01-annotation-anchor.md", dirCaptures: ["alpha"] });
  assert.ok(m.every((x, i) => i === 0 || m[i - 1]!.path < x.path));
  assert.deepEqual(expandGlob(ROOT, ".scratch/*/nothing/*.md"), []);
});

test("reads riddarhuset2's header formats", () => {
  const issues = read();
  const done = byPath(issues, "alpha/issues/02-notes.md");
  assert.equal(done.status, "done");
  assert.equal(done.statusDate, "2026-09-21");
  assert.deepEqual(done.dependsOn, [1]);
  assert.equal(done.feature, "alpha");
  assert.equal(done.number, 2);
  assert.equal(done.title, "Notes on an entry");
  assert.equal(done.hasAcceptance, true);

  assert.deepEqual(byPath(issues, "alpha/issues/04-rename-entry.md").dependsOn, [1, 2]);
  assert.deepEqual(byPath(issues, "alpha/issues/05-export-notes.md").dependsOn, [7]);
  assert.equal(byPath(issues, "alpha/issues/03-notes-inbox-register-and-cli.md").hasAcceptance, false);
  assert.equal(byPath(issues, "beta/issues/01-first.md").independent, true);
  assert.equal(byPath(issues, "alpha/issues/01-annotation-anchor.md").independent, false);
  // riddarhuset2 often writes it mid-line: "PRD §5.1. Independent."
  assert.equal(byPath(issues, "alpha/issues/06-review-copy.md").independent, true);
});

test("a title that repeats the file's number drops it; other leading numbers stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-title-"));
  mkdirSync(join(dir, ".scratch/x/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/x/issues/04-a.md"), "# 04 — Render-parity for override entries\n\nStatus: done\n");
  writeFileSync(join(dir, ".scratch/x/issues/05-b.md"), "# 1914 census import\n\nStatus: done\n");
  writeFileSync(join(dir, ".scratch/x/issues/06-c.md"), "# 07 — Mismatched number\n\nStatus: done\n");
  const b = readBacklog(dir, contract);
  assert.ok(b.ok);
  assert.deepEqual(
    b.issues.map((i) => i.title),
    ["Render-parity for override entries", "1914 census import", "07 — Mismatched number"],
  );
});

test("lines quoted under Comments never count as header fields", () => {
  const i = byPath(read(), "alpha/issues/06-review-copy.md");
  assert.equal(i.status, "ready-for-human");
  assert.equal(i.statusDate, null);
  assert.deepEqual(i.dependsOn, []);
});

test("a file without a status line is kept, with status null", () => {
  const i = byPath(read(), "beta/issues/notes.md");
  assert.equal(i.status, null);
  assert.equal(i.number, null);
});

test("pick order: Independent first, then lowest number; blocked and never-pick excluded", () => {
  const plan = planBacklog(read(), contract);
  assert.deepEqual(plan.pickOrder, [
    ".scratch/beta/issues/01-first.md",
    ".scratch/alpha/issues/01-annotation-anchor.md",
    ".scratch/alpha/issues/03-notes-inbox-register-and-cli.md",
  ]);
});

test("blocked issues say what they wait on, and missing dependencies separately", () => {
  const plan = planBacklog(read(), contract);
  const get = (p: string) => plan.issues.find((i) => i.path === `.scratch/${p}`)!;
  assert.deepEqual(get("alpha/issues/04-rename-entry.md").pick, { state: "blocked", waitingOn: [1], missing: [] });
  assert.deepEqual(get("alpha/issues/05-export-notes.md").pick, { state: "blocked", waitingOn: [], missing: [7] });
  assert.equal(get("alpha/issues/04-rename-entry.md").tone, "idle");
  assert.equal(get("beta/issues/02-needs-answer.md").pick.state, "not-pickable");
});

test("dependencies resolve within the same feature only", () => {
  // beta/02 depends on 01. beta/01 is done; alpha/01 (same number, other feature) is not and must not count.
  const issues = read().map((i) => {
    if (i.path === ".scratch/beta/issues/02-needs-answer.md") return { ...i, status: "ready-for-agent" };
    if (i.path === ".scratch/beta/issues/01-first.md") return { ...i, status: "done" };
    return i;
  });
  const plan = planBacklog(issues, contract);
  const p = plan.issues.find((i) => i.path === ".scratch/beta/issues/02-needs-answer.md")!.pick;
  assert.deepEqual(p, { state: "pickable" });
});

test("tones and lanes follow the contract's status sets", () => {
  const plan = planBacklog(read(), contract);
  assert.deepEqual(
    plan.lanes.map((l) => [l.status, l.issues.length]),
    [
      ["ready-for-agent", 5],
      ["needs-info", 1],
      ["ready-for-human", 1],
      ["wontfix", 1],
      ["done", 1],
      [null, 1],
    ],
  );
  const tone = (p: string) => plan.issues.find((i) => i.path === `.scratch/${p}`)!.tone;
  assert.equal(tone("beta/issues/01-first.md"), "ready");
  assert.equal(tone("beta/issues/02-needs-answer.md"), "stop");
  assert.equal(tone("alpha/issues/06-review-copy.md"), "human");
  assert.equal(tone("alpha/issues/02-notes.md"), "done");
  assert.equal(tone("beta/issues/03-dropped.md"), "idle");
});

test("a pattern that matches nothing is an error, not an empty backlog", () => {
  const b = readBacklog(ROOT, { ...contract, backlog: ".scratch/*/tickets/*.md" });
  assert.ok(!b.ok);
  assert.match(b.errors[0]!, /matched no files/);
});

test("files found but no status line anywhere is an error", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-backlog-"));
  mkdirSync(join(dir, ".scratch/x/issues"), { recursive: true });
  writeFileSync(join(dir, ".scratch/x/issues/01-a.md"), "# A\n\nState: ready\n");
  const b = readBacklog(dir, contract);
  assert.ok(!b.ok);
  assert.match(b.errors[0]!, /none of the 1 backlog files has a line matching status\.pattern/);
});

test("your queue: the contract's human statuses, by feature then number", () => {
  const plan = planBacklog(read(), contract);
  assert.deepEqual(plan.yourQueue, [".scratch/alpha/issues/06-review-copy.md"]);
  const withTriage = planBacklog(
    read().map((i) => (i.path === ".scratch/beta/issues/03-dropped.md" ? { ...i, status: "needs-triage" } : i)),
    contract,
  );
  assert.deepEqual(withTriage.yourQueue, [".scratch/alpha/issues/06-review-copy.md", ".scratch/beta/issues/03-dropped.md"]);
  const noHuman = planBacklog(read(), { ...contract, status: { ...contract.status, human: [] } });
  assert.deepEqual(noHuman.yourQueue, []);
});

test("planBacklog: a done issue is finished when its last done run ended, else on its status-line day", () => {
  const a = byPath(read(), "alpha/issues/02-notes.md");
  const b: Issue = { ...a, path: ".scratch/alpha/issues/09-extra.md", number: 9, statusDate: "2026-09-22" };
  const c: Issue = { ...a, path: ".scratch/alpha/issues/10-nodate.md", number: 10, statusDate: null };
  const issues = [...read(), b, c];
  const plan = planBacklog(issues, contract, { [a.path]: "2026-11-16T14:12:36.826Z" });
  const get = (p: string) => plan.issues.find((i) => i.path === p)!;
  assert.equal(get(a.path).finishedAt, "2026-11-16T14:12:36.826Z", "run end time wins");
  assert.equal(get(b.path).finishedAt, "2026-09-22", "no run: the status-line day");
  assert.equal(get(c.path).finishedAt, null, "no run and no date: unknown");
  assert.ok(plan.issues.filter((i) => i.status !== contract.status.done).every((i) => i.finishedAt === null), "only done issues are finished");
});
