import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { EventBus } from "../src/server/events.ts";
import { ChatService } from "../src/driver/chat.ts";
import { ChatStore } from "../src/driver/chat-store.ts";
import { PROJECT_CHAT_KEY } from "../src/core/chat-keys.ts";
import { localExecutor } from "../src/driver/executor.ts";
import { SkillInstaller, listSkills, type Download } from "../src/driver/skills.ts";
import { TraceStore } from "../src/driver/trace.ts";
import { parseSkillFrontmatter, parseSkillSource, skillInstruction, withSkillMark } from "../src/core/skills.ts";
import { FIX, gitOut, gitTarget } from "./helpers.ts";

const json = { "content-type": "application/json" };
const SID = "11111111-1111-4111-8111-111111111111";

test("parseSkillSource takes what an address bar holds", () => {
  const ok = (s: string) => {
    const r = parseSkillSource(s);
    assert.ok(r.ok, s);
    return r.source;
  };
  assert.deepEqual(ok("https://github.com/leonxlnx/taste-skill"), { owner: "leonxlnx", repo: "taste-skill", ref: null, subdir: "" });
  assert.deepEqual(ok("github.com/o/r.git"), { owner: "o", repo: "r", ref: null, subdir: "" });
  assert.deepEqual(ok("o/r"), { owner: "o", repo: "r", ref: null, subdir: "" });
  assert.deepEqual(ok("https://github.com/o/r/tree/dev/skills/x"), { owner: "o", repo: "r", ref: "dev", subdir: "skills/x" });
  assert.deepEqual(ok("https://github.com/o/r/blob/main/skills/x/SKILL.md?plain=1"), { owner: "o", repo: "r", ref: "main", subdir: "skills/x" });
  for (const bad of ["", "o", "https://gitlab.com/o/r", "https://github.com/o/r/issues/3", "https://github.com/o/r/tree/main/../x", "o/r r"]) {
    assert.equal(parseSkillSource(bad).ok, false, bad);
  }
});

test("parseSkillFrontmatter reads plain, quoted and folded values and ignores nested keys", () => {
  const fm = parseSkillFrontmatter(`---
name: design-taste-frontend
description: >-
  Anti-slop frontend skill.
  Use when building pages.
hooks:
  Stop:
    - name: nope
---
# Body`);
  assert.equal(fm.name, "design-taste-frontend");
  assert.equal(fm.description, "Anti-slop frontend skill. Use when building pages.");
  assert.deepEqual(parseSkillFrontmatter(`---\nname: "tdd"\ndescription: 'Red green'\n---\n`), { name: "tdd", description: "Red green" });
  assert.deepEqual(parseSkillFrontmatter("no front matter"), { name: null, description: null });
});

/** A repo as GitHub's archive would unpack it: skills/taste (with a script and a symlink out), and a hidden copy. */
function fakeRepo(): { download: Download; calls: string[] } {
  const calls: string[] = [];
  const download: Download = async (source) => {
    calls.push(`${source.owner}/${source.repo}@${source.ref ?? "HEAD"}`);
    const base = realpathSync(mkdtempSync(join(tmpdir(), "factory-fakerepo-")));
    const root = join(base, `${source.repo}-main`);
    const taste = join(root, "skills/taste");
    mkdirSync(join(taste, "scripts"), { recursive: true });
    mkdirSync(join(taste, "references"), { recursive: true });
    writeFileSync(join(taste, "SKILL.md"), "---\nname: design-taste-frontend\ndescription: Make pages that don't look AI-made.\n---\n# Taste\n");
    writeFileSync(join(taste, "scripts/gate.mjs"), "console.log('x')\n");
    writeFileSync(join(taste, "references/copy.md"), "copy\n");
    symlinkSync("/etc/hosts", join(taste, "leak"));
    mkdirSync(join(root, "skills/other"), { recursive: true });
    writeFileSync(join(root, "skills/other/SKILL.md"), "---\nname: other\ndescription: Another.\n---\n");
    mkdirSync(join(root, ".claude/skills/taste"), { recursive: true });
    writeFileSync(join(root, ".claude/skills/taste/SKILL.md"), "---\nname: duplicate\n---\n");
    return { root, dispose: () => {} };
  };
  return { download, calls };
}

function makeApp() {
  const path = gitTarget();
  const dataDir = mkdtempSync(join(tmpdir(), "factory-skills-"));
  const fake = fakeRepo();
  const trace = new TraceStore(dataDir);
  const store = new ChatStore(trace.db);
  const bus = new EventBus();
  const argsFile = join(dataDir, "args.json");
  process.env.FAKE_ARGS_FILE = argsFile;
  const service = new ChatService({ store, bus, executor: localExecutor([process.execPath, join(FIX, "fake-claude.mjs")]), today: () => "2026-10-07" });
  const app = createApp(
    { host: "127.0.0.1", port: 4700, dataDir, targets: [{ name: "t", path }] },
    { bus, trace, chat: { service, store }, skills: new SkillInstaller({ download: fake.download }), today: () => "2026-10-07" },
  );
  const post = (url: string, body: unknown) => app.request(url, { method: "POST", headers: json, body: JSON.stringify(body) });
  const lookup = async (url = "https://github.com/leonxlnx/taste-skill") => {
    const r = await post("/api/targets/t/skills/lookup", { url });
    return { status: r.status, body: (await r.json()) as any };
  };
  const install = async (body: object) => {
    const r = await post("/api/targets/t/skills/install", body);
    return { status: r.status, body: (await r.json()) as any };
  };
  return { app, path, dataDir, post, lookup, install, calls: fake.calls, service, args: () => JSON.parse(readFileSync(argsFile, "utf8")).argv as string[] };
}

test("lookup shows what a repo holds, flags scripts, and writes nothing to the target", async () => {
  const c = makeApp();
  const before = gitOut(c.path, "status", "--porcelain");
  const { status, body } = await c.lookup();
  assert.equal(status, 200);
  assert.equal(body.source, "leonxlnx/taste-skill");
  assert.deepEqual(body.candidates.map((x: any) => x.dir).sort(), ["other", "taste"], "the hidden duplicate is not listed twice");
  const taste = body.candidates.find((x: any) => x.dir === "taste");
  assert.equal(taste.name, "design-taste-frontend");
  assert.equal(taste.description, "Make pages that don't look AI-made.");
  assert.equal(taste.files, 3, "the symlink is not counted");
  assert.deepEqual(taste.scripts, ["scripts/gate.mjs"]);
  assert.equal(taste.installed, false);
  assert.equal(gitOut(c.path, "status", "--porcelain"), before);
  assert.equal((await c.lookup("https://gitlab.com/a/b")).status, 422);
});

test("install copies only the picked skill, skips links, and commits just that folder", async () => {
  const c = makeApp();
  const { body: found } = await c.lookup();
  const { status, body } = await c.install({ stage: found.stage, skills: ["taste"] });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.installed, ["taste"]);
  assert.ok(existsSync(join(c.path, ".claude/skills/taste/scripts/gate.mjs")));
  assert.ok(!existsSync(join(c.path, ".claude/skills/taste/leak")), "a symlink out of the repo is never copied");
  assert.ok(!existsSync(join(c.path, ".claude/skills/other")));
  assert.equal(gitOut(c.path, "status", "--porcelain"), "", "the tree stays clean for the next run");
  assert.match(gitOut(c.path, "log", "-1", "--format=%s"), /install skill taste/);
  assert.deepEqual(gitOut(c.path, "show", "--name-only", "--format=", "HEAD").split("\n").every((f) => f.startsWith(".claude/skills/taste/")), true);
  const added = body.skills.find((s: any) => s.dir === "taste");
  assert.deepEqual({ name: added.name, origin: added.origin, path: added.path }, { name: "design-taste-frontend", origin: "added", path: ".claude/skills/taste" });
  const listed = (await (await c.app.request("/api/targets/t/skills")).json()) as any;
  assert.equal(listed.skills[0].dir, "taste", "added skills come first");
});

test("installing again needs Replace, and never overwrites hand edits", async () => {
  const c = makeApp();
  const { body: found } = await c.lookup();
  await c.install({ stage: found.stage, skills: ["taste"] });
  assert.equal((await c.lookup()).body.candidates.find((x: any) => x.dir === "taste").installed, true);
  const again = await c.install({ stage: found.stage, skills: ["taste"] });
  assert.equal(again.status, 409);
  assert.match(again.body.errors[0], /already installed/);
  writeFileSync(join(c.path, ".claude/skills/taste/SKILL.md"), "edited by hand\n");
  const dirty = await c.install({ stage: found.stage, skills: ["taste"], replace: true });
  assert.equal(dirty.status, 409, "uncommitted edits to the skill are never overwritten");
  gitOut(c.path, "checkout", "--", ".claude/skills/taste");
  const done = await c.install({ stage: found.stage, skills: ["taste"], replace: true });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.match(gitOut(c.path, "log", "-1", "--format=%s"), /install skill taste/, "identical files: nothing new is committed");
  assert.equal(gitOut(c.path, "status", "--porcelain"), "");
});

test("bad installs are refused and leave the target alone", async () => {
  const c = makeApp();
  const { body: found } = await c.lookup();
  assert.equal((await c.install({ stage: "nope", skills: ["taste"] })).status, 409);
  assert.equal((await c.install({ stage: found.stage, skills: [] })).status, 409);
  assert.equal((await c.install({ stage: found.stage, skills: ["../../etc"] })).status, 409, "only folders that were found");
  assert.equal((await c.install({ stage: found.stage })).status, 400);
  assert.equal(gitOut(c.path, "status", "--porcelain"), "");
  assert.ok(!existsSync(join(c.path, ".claude/skills/etc")));
});

test("a git-ignored skills folder fails cleanly and nothing is left behind", async () => {
  const c = makeApp();
  writeFileSync(join(c.path, ".gitignore"), ".claude/\n");
  gitOut(c.path, "add", ".gitignore");
  gitOut(c.path, "commit", "-qm", "ignore");
  const { body: found } = await c.lookup();
  const r = await c.install({ stage: found.stage, skills: ["taste"] });
  assert.equal(r.status, 409);
  assert.ok(!existsSync(join(c.path, ".claude/skills/taste")));
});

test("listSkills marks what onboarding put there and what was added", () => {
  const path = gitTarget();
  for (const [dir, text] of [
    ["issue-loop", "---\nname: issue-loop\ndescription: Loop\n---\n"],
    ["tdd", "---\nname: tdd\ndescription: Tests first\n---\n"],
    ["frontend-design", "---\nname: frontend-design\ndescription: Looks\n---\n"],
  ] as const) {
    mkdirSync(join(path, ".claude/skills", dir), { recursive: true });
    writeFileSync(join(path, ".claude/skills", dir, "SKILL.md"), text);
  }
  mkdirSync(join(path, ".claude/skills/not-a-skill"), { recursive: true });
  assert.deepEqual(listSkills(path).map((s) => [s.dir, s.origin]), [["frontend-design", "added"], ["tdd", "bundled"], ["issue-loop", "loop"]]);
});

/** A one-turn stream replying `reply`. */
function transcript(dir: string, reply: string): string {
  const file = join(dir, "t.jsonl");
  const lines = [
    { type: "system", subtype: "init", session_id: SID, model: "fake", permissionMode: "default" },
    { type: "assistant", message: { content: [{ type: "text", text: reply }] }, session_id: SID },
    { type: "result", subtype: "success", is_error: false, session_id: SID, total_cost_usd: 0.01, num_turns: 1, result: reply },
  ];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

test("a chat message can name a skill: the owner sees the slash form, the agent is told where to read it", async () => {
  const c = makeApp();
  const { body: found } = await c.lookup();
  await c.install({ stage: found.stage, skills: ["taste"] });
  process.env.FAKE_TRANSCRIPT = transcript(c.dataDir, "Looks generic indeed.");

  const unknown = await c.post("/api/targets/t/project-chat", { text: "hi", skill: "nope" });
  assert.equal(unknown.status, 400);
  const loop = await c.post("/api/targets/t/project-chat", { text: "hi", skill: "issue-loop" });
  assert.equal(loop.status, 400, "the loop's own skill is not a chat skill");

  assert.equal((await c.post("/api/targets/t/project-chat", { text: "make the hero less generic", skill: "taste" })).status, 202);
  for (let i = 0; i < 200 && c.service.isActive("t", PROJECT_CHAT_KEY); i++) await new Promise((r) => setTimeout(r, 25));
  const view = (await (await c.app.request("/api/targets/t/project-chat")).json()) as any;
  assert.equal(view.messages[0].text, "/taste make the hero less generic");
  const prompt = c.args()[c.args().indexOf("-p") + 1]!;
  assert.ok(prompt.includes(skillInstruction({ dir: "taste", name: "design-taste-frontend", path: ".claude/skills/taste" })), prompt);
  assert.ok(prompt.includes("make the hero less generic"));
  assert.ok(prompt.includes(".claude/skills/taste/SKILL.md"));
});

test("withSkillMark leaves a plain message alone", () => {
  assert.equal(withSkillMark(null, "hello"), "hello");
  assert.equal(withSkillMark({ dir: "tdd", name: "tdd", path: "p" }, ""), "/tdd");
});
