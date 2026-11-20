import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContract } from "../src/core/contract.ts";
import { detect } from "../src/onboard/detect.ts";
import { buildContract, initTarget } from "../src/onboard/init.ts";
import { checkScaffold, oneLine, packageName, scaffoldProject, stackIds } from "../src/onboard/scaffold.ts";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-scaffold-")));
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

test("scaffold: node-ts creates the folder, a git repo on main and starter files with the name filled in", () => {
  const dir = join(tmp(), "my-lib");
  const r = scaffoldProject(dir, { stack: "node-ts", name: "My Lib", description: 'A "quoted"\nsecond line' });
  assert.ok(r.ok);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD"), "main");
  assert.ok(r.written.includes(".gitignore"), "_gitignore is written as .gitignore");
  assert.ok(!existsSync(join(dir, "_gitignore")));
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(pkg.name, "my-lib");
  assert.equal(pkg.description, "A 'quoted'");
  assert.doesNotMatch(readFileSync(join(dir, "README.md"), "utf8"), /\{\{/);
});

test("scaffold: the result reads as a node project whose gate is its own `gate` script", () => {
  const dir = join(tmp(), "a");
  const r = scaffoldProject(dir, { stack: "web", name: "a" });
  assert.ok(r.ok);
  assert.equal(r.gate, "npm run gate");
  const f = detect(dir);
  assert.equal(f.stack, "node");
  assert.equal(f.gateSource, "script");
  assert.match(readFileSync(join(dir, "src/App.tsx"), "utf8"), /greeting\("a"\)/);
});

test("scaffold: every stack that writes files ships a gate and a test, so the first run starts green", () => {
  for (const id of stackIds().filter((s) => s !== "none")) {
    const dir = join(tmp(), id);
    const r = scaffoldProject(dir, { stack: id, name: id });
    assert.ok(r.ok, id);
    const scripts = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts;
    for (const s of ["gate", "test", "typecheck", "build"]) assert.ok(scripts[s], `${id} has a ${s} script`);
    assert.ok(r.written.some((f) => f.startsWith("test/")), `${id} has a test`);
  }
});

test("scaffold: 'none' is just the folder and git, with no gate for the first issue to create", () => {
  const dir = join(tmp(), "bare");
  const r = scaffoldProject(dir, { stack: "none", name: "bare" });
  assert.ok(r.ok);
  assert.deepEqual(r.written, []);
  assert.equal(r.gate, null);
  assert.ok(existsSync(join(dir, ".git")));
});

test("scaffold: a folder with content, a folder inside another repo and an unknown stack are refused untouched", () => {
  const used = tmp();
  writeFileSync(join(used, "a.txt"), "x");
  const full = scaffoldProject(used, { stack: "node-ts", name: "x" });
  assert.ok(!full.ok && /not empty/.test(full.error));
  assert.ok(!existsSync(join(used, "package.json")));

  const outer = tmp();
  git(outer, "init", "-q", "-b", "main");
  const nested = scaffoldProject(join(outer, "pkg"), { stack: "node-ts", name: "pkg" });
  assert.ok(!nested.ok && /inside the git repo/.test(nested.error));
  assert.ok(!existsSync(join(outer, "pkg")));

  const bad = scaffoldProject(join(tmp(), "z"), { stack: "cobol", name: "z" });
  assert.ok(!bad.ok && /node-ts, web, none/.test(bad.error));
});

test("scaffold: an existing empty repo is reused, and a dotfile-only folder counts as empty", () => {
  const dir = tmp();
  git(dir, "init", "-q", "-b", "trunk");
  writeFileSync(join(dir, ".DS_Store"), "");
  const r = scaffoldProject(dir, { stack: "node-ts", name: "x" });
  assert.ok(r.ok);
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD"), "trunk");
});

test("scaffold then init: onboarding a scaffolded project writes a valid contract on the starter's gate", () => {
  const dir = join(tmp(), "p");
  assert.ok(scaffoldProject(dir, { stack: "node-ts", name: "p" }).ok);
  const facts = detect(dir);
  const contract = buildContract(facts) as { loops: { issue: { gate: string } }; branch: string };
  assert.equal(contract.loops.issue.gate, "npm run gate");
  assert.equal(contract.branch, "main");
  const init = initTarget(facts);
  assert.deepEqual(init.errors, []);
  assert.ok(parseContract(readFileSync(join(dir, "factory.config.json"), "utf8")).ok);
  assert.ok(!init.written.includes("package.json") && !init.skipped.includes("package.json"), "init never touches the starter's files");
});

test("checkScaffold: nothing to install or run for a stack without a manifest", async () => {
  const dir = join(tmp(), "bare");
  assert.ok(scaffoldProject(dir, { stack: "none", name: "bare" }).ok);
  assert.deepEqual(await checkScaffold(dir), { ok: true });
});

test("checkScaffold: a failing gate is reported with the step and the output tail", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "x"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", scripts: { gate: "echo broken >&2; exit 3" } }));
  const r = await checkScaffold(dir, { install: false });
  assert.ok(!r.ok);
  assert.equal(r.step, "npm run gate");
  assert.match(r.output, /broken/);
});

test("names: package names and one-line descriptions are made safe", () => {
  assert.equal(packageName("  My Cool App!! "), "my-cool-app");
  assert.equal(packageName("###"), "project");
  assert.equal(oneLine('a "b" \\ c\nd'), "a 'b' ' c");
  assert.ok(oneLine("x".repeat(500)).length <= 140);
});
