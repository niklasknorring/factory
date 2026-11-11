import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { parseContract } from "../src/core/contract.ts";
import { isWorkBranch, matchesPattern, validBranchName, validBranchPattern } from "../src/core/branches.ts";
import { preflight } from "../src/driver/preflight.ts";
import { pullRequestUrl } from "../src/driver/push.ts";
import type { Runner } from "../src/driver/runner.ts";
import { FIX, gitTarget } from "./helpers.ts";

const json = { "content-type": "application/json" };
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

test("contract: workBranches are optional name patterns", () => {
  const base = JSON.parse(readFileSync(join(FIX, "target/factory.config.json"), "utf8"));
  assert.equal((parseContract(JSON.stringify(base)) as any).contract.workBranches, undefined);
  assert.deepEqual((parseContract(JSON.stringify({ ...base, workBranches: ["feat/*"] })) as any).contract.workBranches, ["feat/*"]);
  for (const bad of ["*", "feat", "--x/*", "feat/../x", ""]) {
    assert.match((parseContract(JSON.stringify({ ...base, workBranches: [bad] })) as any).errors.join(), /workBranches/, bad);
  }
});

test("branch names and patterns", () => {
  assert.ok(validBranchName("feat/mylly-suite") && validBranchName("fix_1.2"));
  for (const bad of ["", "-x", "a b", "a..b", "a//b", "a/", "a.lock", ".hidden", "a/.b", "x~1", "x:y"]) assert.ok(!validBranchName(bad), bad);
  assert.ok(validBranchPattern("feat/*") && validBranchPattern("release/v*"));
  assert.ok(matchesPattern("feat/*", "feat/a") && matchesPattern("feat/*", "feat/a/b"));
  assert.ok(!matchesPattern("feat/*", "feat/") && !matchesPattern("feat/*", "xfeat/a") && !matchesPattern("feat/*", "main"));
  assert.ok(isWorkBranch({ branch: "main", workBranches: ["feat/*"] }, "main"));
  assert.ok(!isWorkBranch({ branch: "main" }, "feat/a"));
});

test("GitHub pull request links", () => {
  const want = "https://github.com/o/r/compare/main...feat/x?expand=1";
  for (const url of ["git@github.com:o/r.git", "https://github.com/o/r.git", "https://github.com/o/r", "ssh://git@github.com/o/r.git", "https://tok@github.com/o/r.git"]) {
    assert.equal(pullRequestUrl(url, "main", "feat/x"), want, url);
  }
  assert.equal(pullRequestUrl("/tmp/bare.git", "main", "feat/x"), null);
  assert.equal(pullRequestUrl("git@gitlab.com:o/r.git", "main", "feat/x"), null);
});

function setup(o: { work?: boolean; active?: boolean } = {}) {
  const path = gitTarget();
  const file = join(path, "factory.config.json");
  const c = JSON.parse(readFileSync(file, "utf8"));
  c.push = { remote: "origin" };
  if (o.work !== false) c.workBranches = ["feat/*"];
  writeFileSync(file, JSON.stringify(c, null, 2));
  g(path, "commit", "-qam", "contract");
  const remote = realpathSync(mkdtempSync(join(tmpdir(), "factory-remote-")));
  g(remote, "init", "-q", "--bare", "-b", "main");
  g(path, "remote", "add", "origin", remote);
  g(path, "push", "-q", "origin", "main");
  const runner = { isActive: () => !!o.active } as unknown as Runner;
  const app = createApp({ host: "127.0.0.1", port: 4700, dataDir: mkdtempSync(join(tmpdir(), "factory-br-")), targets: [{ name: "t", path }] }, { runner });
  const call = async (url: string, body?: unknown) => {
    const r = await app.request(url, body === undefined ? {} : { method: "POST", headers: json, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const commitHere = (name: string) => {
    writeFileSync(join(path, name), name);
    g(path, "add", name);
    g(path, "commit", "-qm", `add ${name}`);
  };
  return { app, path, remote, call, commitHere };
}

test("branches: list, create from the base, switch, and the refusals", async () => {
  const t = setup();
  const l0 = await t.call("/api/targets/t/branches");
  assert.deepEqual([l0.body.current, l0.body.base, l0.body.patterns, l0.body.local], ["main", "main", ["feat/*"], ["main"]]);

  const made = await t.call("/api/targets/t/branch", { name: "feat/suite", create: true });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual([made.body.current, made.body.local, made.body.created], ["feat/suite", ["main", "feat/suite"], true]);
  assert.equal(g(t.path, "rev-parse", "--abbrev-ref", "HEAD"), "feat/suite");

  assert.match((await t.call("/api/targets/t/branch", { name: "feat/suite", create: true })).body.errors[0], /already exists/);
  assert.match((await t.call("/api/targets/t/branch", { name: "hotfix/x", create: true })).body.errors[0], /not a branch the contract allows/);
  assert.match((await t.call("/api/targets/t/branch", { name: "feat/a b", create: true })).body.errors[0], /not a usable branch name/);
  assert.match((await t.call("/api/targets/t/branch", { name: "feat/none", create: false })).body.errors[0], /no local branch/);

  assert.equal((await t.call("/api/targets/t/branch", { name: "main", create: false })).body.current, "main");
  assert.equal(g(t.path, "rev-parse", "--abbrev-ref", "HEAD"), "main");

  // A new branch starts at the base even when another work branch is checked out.
  await t.call("/api/targets/t/branch", { name: "feat/suite", create: false });
  t.commitHere("only-on-suite.txt");
  const second = await t.call("/api/targets/t/branch", { name: "feat/other", create: true });
  assert.equal(second.status, 200);
  assert.throws(() => g(t.path, "cat-file", "-e", "HEAD:only-on-suite.txt"));
});

test("branches: refused with uncommitted files, during a run, and without the opt-in", async () => {
  const t = setup();
  writeFileSync(join(t.path, "dirty.txt"), "x");
  const dirty = await t.call("/api/targets/t/branch", { name: "feat/x", create: true });
  assert.equal(dirty.status, 409);
  assert.match(dirty.body.errors[0], /uncommitted/);
  assert.equal(g(t.path, "rev-parse", "--abbrev-ref", "HEAD"), "main");

  const busy = setup({ active: true });
  const r = await busy.call("/api/targets/t/branch", { name: "feat/x", create: true });
  assert.equal(r.status, 409);
  assert.match(r.body.errors[0], /run or a push is active/);

  const off = setup({ work: false });
  assert.equal((await off.call("/api/targets/t/branches")).status, 404);
  assert.equal((await off.call("/api/targets/t/branch", { name: "feat/x", create: true })).status, 404);
  assert.equal(((await off.call("/api/targets")).body as any[])[0].workBranches, undefined);
  assert.equal(((await t.call("/api/targets")).body as any[])[0].workBranches, true);
});

test("preflight: a run may happen on a work branch, not on any other", async () => {
  const t = setup();
  const issue = ".scratch/alpha/issues/01-annotation-anchor.md";
  g(t.path, "switch", "-q", "-c", "feat/x");
  const ok = await preflight(t.path, issue, "main");
  assert.ok(ok.ok, JSON.stringify(ok));
  g(t.path, "switch", "-q", "-c", "other");
  const bad = await preflight(t.path, issue, "main");
  assert.ok(!bad.ok);
  assert.match(bad.reasons.join(" "), /on branch "other", the contract says "main" \(or feat\/\*\)/);
});

test("push from a work branch: only its own commits, to the same-named remote branch", async () => {
  const t = setup();
  await t.call("/api/targets/t/branch", { name: "feat/suite", create: true });
  const s0 = (await t.call("/api/targets/t/push?fetch=1")).body;
  assert.deepEqual([s0.branch, s0.base, s0.onBranch, s0.ahead, s0.newBranch, s0.prUrl], ["feat/suite", "main", true, [], true, null]);

  t.commitHere("a.txt");
  const s1 = (await t.call("/api/targets/t/push?fetch=1")).body;
  assert.equal(s1.ahead.length, 1, "history before the branch point is not listed");
  assert.match(s1.ahead[0], /add a\.txt$/);

  const r = await t.call("/api/targets/t/push", { head: s1.head });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(g(t.remote, "log", "--format=%s", "feat/suite").split("\n")[0], "add a.txt");
  assert.notEqual(g(t.remote, "rev-parse", "main"), g(t.remote, "rev-parse", "feat/suite"), "main on the remote is untouched");

  g(t.path, "remote", "set-url", "origin", "git@github.com:o/r.git");
  const s2 = (await t.call("/api/targets/t/push")).body;
  assert.equal(s2.prUrl, "https://github.com/o/r/compare/main...feat/suite?expand=1");
  assert.deepEqual([s2.ahead, s2.newBranch], [[], false]);

  // Back on the base branch, push is about main again and offers no pull request.
  g(t.path, "remote", "set-url", "origin", t.remote);
  await t.call("/api/targets/t/branch", { name: "main", create: false });
  const s3 = (await t.call("/api/targets/t/push")).body;
  assert.deepEqual([s3.branch, s3.prUrl, s3.onBranch], ["main", null, true]);
});

test("push is refused off every allowed branch", async () => {
  const t = setup();
  g(t.path, "switch", "-q", "-c", "scratch");
  const s = (await t.call("/api/targets/t/push")).body;
  assert.deepEqual([s.branch, s.onBranch], ["main", false]);
  const r = await t.call("/api/targets/t/push", { head: s.head });
  assert.equal(r.status, 409);
  assert.match(r.body.errors.join(" "), /not on main or feat\/\*/);
});
