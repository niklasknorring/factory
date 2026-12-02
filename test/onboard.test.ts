import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseContract } from "../src/core/contract.ts";
import { candidates, installSkill } from "../src/onboard/candidates.ts";
import { detect } from "../src/onboard/detect.ts";
import { buildContract, initTarget } from "../src/onboard/init.ts";
import { nameFor, registerTarget } from "../src/onboard/register.ts";
import { verifyTarget } from "../src/onboard/verify.ts";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "factory-onboard-")));
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" }).trim();
const write = (dir: string, rel: string, text: string) => {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const commitAll = (dir: string) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "x");
};

test("detect: an empty directory is greenfield with no gate", () => {
  const f = detect(tmp());
  assert.equal(f.empty, true);
  assert.equal(f.stack, "unknown");
  assert.equal(f.gate, null);
  assert.equal(f.git.isRepo, false);
});

test("detect: a missing directory is reported, not thrown", () => {
  const f = detect(join(tmp(), "not-yet"));
  assert.equal(f.exists, false);
  assert.equal(f.empty, true);
});

test("detect: prefers the repo's own gate script, else chains the checks it has", () => {
  const a = tmp();
  write(a, "package.json", JSON.stringify({ scripts: { gate: "x", test: "y" } }));
  assert.deepEqual([detect(a).gate, detect(a).gateSource], ["npm run gate", "script"]);

  const b = tmp();
  write(b, "package.json", JSON.stringify({ scripts: { lint: "l", test: "t", build: "b" } }));
  write(b, "pnpm-lock.yaml", "");
  const f = detect(b);
  assert.equal(f.packageManager, "pnpm");
  assert.equal(f.gate, "pnpm run lint && pnpm test && pnpm run build");

  const c = tmp();
  write(c, "package.json", JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
  assert.equal(detect(c).gate, null);
});

test("detect: a repo nested inside another repo is not treated as its own", () => {
  const outer = tmp();
  git(outer, "init", "-q", "-b", "main");
  const inner = join(outer, "sub");
  mkdirSync(inner);
  assert.equal(detect(inner).git.isRepo, false);
});

test("init: builds a valid, runnable skeleton from nothing, and never overwrites", () => {
  const dir = join(tmp(), "fresh");
  const r = initTarget(detect(dir));
  assert.deepEqual(r.errors, []);
  for (const f of [
    "factory.config.json",
    ".claude/skills/issue-loop/SKILL.md",
    ".claude/skills/tdd",
    "docs/agents/issue-tracker.md",
    "docs/agents/triage-labels.md",
    ".scratch/issue-loop/log.md",
  ]) assert.ok(r.written.includes(f), `${f} written`);

  const contract = parseContract(readFileSync(join(dir, "factory.config.json"), "utf8"));
  assert.ok(contract.ok, contract.ok ? "" : contract.errors.join("; "));
  assert.equal(contract.contract.branch, "main");
  assert.equal(contract.contract.loops.issue!.gate, "npm run gate");
  assert.ok(contract.contract.loops.issue!.allowedTools!.includes("Bash(npm install*)"), "greenfield may install");
  assert.ok(contract.contract.loops.issue!.disallowedTools!.includes("Bash(git push*)"));
  assert.ok(readFileSync(join(dir, ".claude/skills/issue-loop/SKILL.md"), "utf8").includes("factory-result"));
  assert.equal(git(dir, "rev-parse", "--is-inside-work-tree"), "true");

  const again = initTarget(detect(dir));
  assert.deepEqual(again.written, []);
  assert.ok(again.skipped.includes("factory.config.json"));
});

test("init: an existing gate is used and installs are not pre-approved", () => {
  const dir = tmp();
  write(dir, "package.json", JSON.stringify({ scripts: { gate: "x" } }));
  initTarget(detect(dir));
  const c = JSON.parse(readFileSync(join(dir, "factory.config.json"), "utf8"));
  assert.equal(c.loops.issue.gate, "npm run gate");
  assert.ok(!c.loops.issue.allowedTools.some((t: string) => t.includes("install")));
});

test("init: a machine with only Copilot gets a Copilot loop that the contract accepts", () => {
  const f = detect(tmp());
  f.agents = { claude: false, copilot: true };
  const r = parseContract(JSON.stringify(buildContract(f)));
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  assert.equal(r.contract.loops.issue!.agent, "copilot");
});

test("register: creates the config, is idempotent, renames on a name clash", () => {
  const a = registerTarget(null, "/work/my app", undefined);
  assert.ok(a.ok && a.changed && a.name === "my-app");
  const again = registerTarget(a.ok ? a.text : "", "/work/my app");
  assert.ok(again.ok && !again.changed && again.name === "my-app");
  const clash = registerTarget(a.ok ? a.text : "", "/other/my app");
  assert.ok(clash.ok && clash.name === "my-app-2");
  assert.equal(nameFor("/x/.Weird_Name!"), "weird_name");
});

test("register: keeps the other keys and refuses broken JSON", () => {
  const cur = JSON.stringify({ port: 4800, groups: [], targets: [{ name: "a", path: "/a" }] });
  const r = registerTarget(cur, "/b");
  assert.ok(r.ok);
  const parsed = JSON.parse(r.ok ? r.text : "{}");
  assert.equal(parsed.port, 4800);
  assert.equal(parsed.targets.length, 2);
  assert.ok(!registerTarget("{nope", "/b").ok);
});

test("verify: a fresh skeleton with no issues is not ready; a ready issue and a commit make it ready", async () => {
  const dir = join(tmp(), "proj");
  initTarget(detect(dir));
  commitAll(dir);

  let r = await verifyTarget(dir, { registered: true });
  assert.equal(r.ok, false);
  assert.match(r.checks.find((c) => c.name === "backlog")!.detail, /matched no files/);

  write(dir, ".scratch/setup/issues/01-gate.md", "# Create the gate\n\nStatus: ready-for-agent\n\nIndependent.\n\n## What\n\nx\n\n## Acceptance\n\n- `npm run gate` exits 0\n");
  write(dir, ".scratch/setup/issues/02-later.md", "# Later\n\nStatus: needs-triage\n\n## What\n\nx\n");
  r = await verifyTarget(dir, { registered: true });
  assert.match(r.checks.find((c) => c.name === "git state")!.detail, /uncommitted/);

  commitAll(dir);
  r = await verifyTarget(dir, { registered: true });
  assert.ok(r.ok, r.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join("; "));
  assert.equal(r.ready, 1);
  assert.equal(r.total, 2);

  r = await verifyTarget(dir, { registered: false });
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => c.name), ["registered"]);
});

test("verify: a ready issue without acceptance, and a loop skill without the result block, are flagged", async () => {
  const dir = join(tmp(), "proj");
  initTarget(detect(dir));
  write(dir, ".scratch/f/issues/01-x.md", "# X\n\nStatus: ready-for-agent\n\n## What\n\nx\n");
  write(dir, ".claude/skills/issue-loop/SKILL.md", "---\nname: issue-loop\n---\nDo it.\n");
  commitAll(dir);
  const bad = (await verifyTarget(dir, { registered: true })).checks.filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(bad.sort(), ["acceptance", "loop skill"]);
});

test("init: refuses a folder inside another repo instead of nesting a new one", () => {
  const outer = tmp();
  git(outer, "init", "-q", "-b", "main");
  const inner = join(outer, "pkg");
  mkdirSync(inner);
  const r = initTarget(detect(inner));
  assert.match(r.errors[0]!, /inside the git repo/);
  assert.deepEqual(r.written, []);
});

test("candidates: workspace folders minus the factory, missing, nested and registered ones", () => {
  const factory = tmp();
  const fresh = tmp();
  const done = tmp();
  const outer = tmp();
  git(outer, "init", "-q", "-b", "main");
  const nested = join(outer, "pkg");
  mkdirSync(nested);
  write(fresh, "a.txt", "x");
  const got = candidates([factory, fresh, done, nested, join(tmp(), "nope"), fresh], factory, [done]);
  assert.deepEqual(got.map((c) => c.skip), ["factory", null, "registered", "inside-other-repo", "missing"]);
});

test("candidates: an empty, never-initialised folder qualifies (greenfield)", () => {
  assert.equal(candidates([tmp()], tmp(), [])[0]!.skip, null);
});

test("install-skill: links once, is idempotent, refuses to replace something else", () => {
  const home = tmp();
  const factory = tmp();
  mkdirSync(join(factory, ".agents/skills/onboard"), { recursive: true });
  const a = installSkill(home, factory);
  assert.ok(a.ok && a.changed);
  assert.ok(lstatSync(join(home, ".claude/skills/onboard")).isSymbolicLink());
  const b = installSkill(home, factory);
  assert.ok(b.ok && !b.changed);
  const other = tmp();
  mkdirSync(join(other, ".agents/skills/onboard"), { recursive: true });
  assert.ok(!installSkill(home, other).ok);
});

test("init: the contract gets a run command from the repo's own scripts, and none when it has no dev script", () => {
  const f = detect(tmp());
  const run = (o: Partial<typeof f>) => (buildContract({ ...f, ...o }) as { run?: { command: string } }).run;
  assert.equal(run({ stack: "node", scripts: { dev: "vite", start: "x" }, packageManager: "pnpm" })?.command, "pnpm run dev");
  assert.equal(run({ stack: "node", scripts: { start: "node s.js" }, packageManager: "npm" })?.command, "npm run start");
  assert.equal(run({ stack: "node", scripts: { test: "x" }, packageManager: "npm" }), undefined);
  assert.equal(run({ stack: "cargo", scripts: {}, packageManager: null }), undefined);
  const r = parseContract(JSON.stringify(buildContract({ ...f, stack: "node", scripts: { dev: "vite" }, packageManager: "npm" })));
  assert.ok(r.ok && r.contract.run?.command === "npm run dev");
});
