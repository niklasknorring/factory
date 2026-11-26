import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { claudeAdapter, skillEditSettings } from "../src/agents/claude.ts";

const HOOK = join(import.meta.dirname, "../src/agents/claude-skill-hook.mjs");

/** Run the hook the way Claude Code does: request JSON on stdin, answer JSON on stdout. */
function ask(tools: string[], request: object): any {
  const r = spawnSync(process.execPath, [HOOK, ...tools], { input: JSON.stringify(request), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

function project() {
  const cwd = mkdtempSync(join(tmpdir(), "factory-hook-"));
  mkdirSync(join(cwd, ".claude/skills/issue-loop"), { recursive: true });
  writeFileSync(join(cwd, ".claude/skills/issue-loop/SKILL.md"), "x");
  writeFileSync(join(cwd, ".claude/settings.json"), "{}");
  return cwd;
}
const edit = (cwd: string, file_path: string, tool_name = "Edit") => ({ cwd, tool_name, tool_input: { file_path } });

test("hook allows edits to a target's skills, commands and agents, and only those", () => {
  const cwd = project();
  const allow = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
  assert.deepEqual(ask(["Edit"], edit(cwd, join(cwd, ".claude/skills/issue-loop/SKILL.md"))), allow);
  assert.deepEqual(ask(["Edit"], edit(cwd, ".claude/skills/issue-loop/SKILL.md")), allow, "relative path");
  assert.deepEqual(ask(["Edit"], edit(cwd, join(cwd, ".claude/skills/new-skill/SKILL.md"))), allow, "a file that doesn't exist yet");
  assert.deepEqual(ask(["Edit"], edit(cwd, join(cwd, ".claude/commands/x.md"))), allow);
  assert.equal(ask(["Edit"], edit(cwd, join(cwd, ".claude/settings.json"))), null, "settings stay protected");
  assert.equal(ask(["Edit"], edit(cwd, join(cwd, ".claude/skills/../settings.json"))), null, "no climbing out");
  assert.equal(ask(["Edit"], edit(cwd, join(cwd, ".git/config"))), null);
  assert.equal(ask(["Edit"], edit(cwd, join(tmpdir(), ".claude/skills/x/SKILL.md"))), null, "another project's skills");
});

test("hook follows symlinks and honours the tools the contract allowed", () => {
  const cwd = project();
  const outside = mkdtempSync(join(tmpdir(), "factory-hook-out-"));
  symlinkSync(outside, join(cwd, ".claude/skills/escape"));
  assert.equal(ask(["Edit"], edit(cwd, join(cwd, ".claude/skills/escape/SKILL.md"))), null, "a symlink out of the folder");
  const file = join(cwd, ".claude/skills/issue-loop/SKILL.md");
  assert.equal(ask(["Edit"], edit(cwd, file, "Write")), null, "Write wasn't allowed");
  assert.ok(ask(["Edit", "Write"], edit(cwd, file, "Write")));
  assert.equal(ask(["Edit"], edit(cwd, file, "Bash")), null);
  assert.equal(ask(["Edit"], { cwd, tool_name: "Edit", tool_input: {} }), null);
});

test("loopFlags adds the hook only when the contract allows a file-editing tool", () => {
  const loop = { agent: "claude", command: "/x {path}", gate: "true", timeoutSeconds: 60, stallSeconds: 600 };
  assert.deepEqual(skillEditSettings(undefined), []);
  assert.deepEqual(skillEditSettings(["Bash(npm run *)"]), []);
  assert.ok(!claudeAdapter.loopFlags({ ...loop, allowedTools: ["Bash(npm run *)"] }).includes("--settings"));
  const f = claudeAdapter.loopFlags({ ...loop, allowedTools: ["Edit", "Bash(npm run *)"] });
  const hooks = JSON.parse(f[f.indexOf("--settings") + 1]!).hooks.PermissionRequest;
  assert.equal(hooks[0].matcher, "Edit");
  assert.match(hooks[0].hooks[0].command, /claude-skill-hook\.mjs" "Edit"$/);
});
