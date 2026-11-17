import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAdapter } from "../src/agents/claude.ts";
import { CONTRACT_FILE, loadContract, parseContract, type LoopSpec } from "../src/core/contract.ts";

const FIXTURE = readFileSync(join(import.meta.dirname, "fixtures/target", CONTRACT_FILE), "utf8");
const base = () => JSON.parse(FIXTURE) as Record<string, any>;
const errorsOf = (c: unknown) => {
  const r = parseContract(JSON.stringify(c));
  assert.ok(!r.ok, "expected the contract to be rejected");
  return r.errors;
};

test("the fixture contract (riddarhuset2's format) is valid and compiles its patterns", () => {
  const r = parseContract(FIXTURE);
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  const c = r.contract;
  assert.deepEqual(c.status.pattern.exec("# T\n\nStatus: done (2026-09-21)\n")?.slice(1), ["done", "2026-09-21"]);
  assert.equal(c.dependsOn.exec("x\nDepends on 09, 11. PRD")?.[1], "09, 11");
  assert.ok(c.independent.test("intro\nIndependent. PRD §1"));
  assert.equal(c.acceptance, "## Acceptance");
  assert.deepEqual(c.status.human, ["ready-for-human", "needs-triage"]);
});

test("reports each kind of invalid field", () => {
  const c = base();
  c.backlog = "../elsewhere/*.md";
  c.status.pickable = "ready-for-agent";
  c.status.done = "";
  c.loops.issue.command = "/issue-loop";
  c.loops.issue.timeoutSeconds = -1;
  delete c.branch;
  const e = errorsOf(c);
  for (const want of [
    "backlog must be a relative path",
    "status.pickable must be an array",
    "status.done must be a non-empty string",
    "loops.issue.command must contain {path}",
    "loops.issue.timeoutSeconds",
    "branch must be",
  ]) {
    assert.ok(e.some((m) => m.startsWith(want)), `missing error "${want}" in ${JSON.stringify(e)}`);
  }
});

test("an invalid regex is reported with its field name, not thrown", () => {
  const c = base();
  c.dependsOn = "Depends on ([0-9";
  const e = errorsOf(c);
  assert.equal(e.length, 1);
  assert.match(e[0]!, /^dependsOn is not a valid regular expression/);
});

test("patterns without the needed capture group are rejected", () => {
  const c = base();
  c.status.pattern = "^Status: [a-z-]+";
  assert.match(errorsOf(c)[0]!, /^status\.pattern needs at least 1 capture group/);
});

test("contradictory status sets are rejected", () => {
  const c = base();
  c.status.neverPick = ["ready-for-agent", "wontfix"];
  const e = errorsOf(c);
  assert.ok(e.some((m) => m.includes(`"ready-for-agent" is both pickable and in neverPick`)));
  assert.ok(e.some((m) => m.includes(`escalated status "needs-info" must also be in neverPick`)));
});

test("loadContract distinguishes missing, invalid and valid", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-contract-"));
  assert.deepEqual(loadContract(dir), { state: "missing" });
  writeFileSync(join(dir, CONTRACT_FILE), "{");
  assert.equal(loadContract(dir).state, "invalid");
  writeFileSync(join(dir, CONTRACT_FILE), FIXTURE);
  assert.equal(loadContract(dir).state, "valid");
});

test("loop agent options become claude flags; bypassPermissions is refused", async () => {
  const agentFlags = (l: LoopSpec) => claudeAdapter.loopFlags(l);
  const c = base();
  Object.assign(c.loops.issue, {
    maxBudgetUsd: 5,
    permissionMode: "acceptEdits",
    allowedTools: ["Bash(npm run *)", "Bash(git commit *)"],
    disallowedTools: ["Bash(git push *)"],
    settingSources: ["project", "local"],
    model: "sonnet",
    effort: "medium",
  });
  const r = parseContract(JSON.stringify(c));
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  assert.deepEqual(agentFlags(r.contract.loops.issue!), [
    "--max-budget-usd", "5",
    "--permission-mode", "acceptEdits",
    "--allowedTools", "Bash(npm run *)", "Bash(git commit *)",
    "--disallowedTools", "Bash(git push *)",
    "--setting-sources", "project,local",
    "--model", "sonnet",
    "--effort", "medium",
  ]);

  const bad = base();
  Object.assign(bad.loops.issue, { permissionMode: "bypassPermissions", settingSources: ["everything"], model: "", effort: "turbo" });
  const e = errorsOf(bad);
  assert.ok(e.some((m) => /permissionMode must be one of .* \(bypassPermissions is not allowed\)/.test(m)));
  assert.ok(e.some((m) => /settingSources: "everything"/.test(m)));
  assert.ok(e.some((m) => /model must be a non-empty string/.test(m)));
  assert.ok(e.some((m) => /effort must be one of/.test(m)));
  assert.deepEqual(agentFlags((parseContract(FIXTURE) as any).contract.loops.issue), []);
});

test("a loop names its agent; unknown agents are refused; chats follow the issue loop's agent", () => {
  const c = base();
  assert.equal((parseContract(JSON.stringify(c)) as any).contract.loops.issue.agent, "claude", "claude by default");
  assert.equal((parseContract(JSON.stringify(c)) as any).contract.chatAgent, "claude");
  c.loops.issue.agent = "copilot";
  const r = parseContract(JSON.stringify(c));
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  assert.equal(r.contract.chatAgent, "copilot");
  c.chatAgent = "claude";
  assert.equal((parseContract(JSON.stringify(c)) as any).contract.chatAgent, "claude");
  const bad = base();
  bad.loops.issue.agent = "codex";
  bad.chatAgent = 3;
  const e = errorsOf(bad);
  assert.ok(e.some((m) => /loops\.issue\.agent must be one of claude, copilot, got "codex"/.test(m)));
  assert.ok(e.some((m) => /chatAgent must be one of claude, copilot/.test(m)));
});

test("agent profiles are validated independently and the selected profile becomes the effective loop options", () => {
  const c = base();
  c.loops.issue.agent = "copilot";
  c.loops.issue.agentProfiles = {
    claude: {
      maxBudgetUsd: 6,
      permissionMode: "acceptEdits",
      allowedTools: ["Bash(npm run *)"],
      disallowedTools: ["Read(./**/.env)"],
      settingSources: ["project", "local"],
    },
    copilot: {
      model: "gpt-4.1",
      allowedTools: ["shell(npm run:*)"],
      disallowedTools: ["shell(git push:*)"],
    },
  };
  const copilot = parseContract(JSON.stringify(c));
  assert.ok(copilot.ok, copilot.ok ? "" : copilot.errors.join("; "));
  assert.equal(copilot.contract.loops.issue!.model, "gpt-4.1");
  assert.deepEqual(copilot.contract.loops.issue!.allowedTools, ["shell(npm run:*)"]);
  assert.equal(copilot.contract.loops.issue!.maxBudgetUsd, undefined);
  assert.deepEqual(copilot.contract.loops.issue!.agentProfiles?.claude?.allowedTools, ["Bash(npm run *)"]);

  c.loops.issue.agent = "claude";
  const claude = parseContract(JSON.stringify(c));
  assert.ok(claude.ok, claude.ok ? "" : claude.errors.join("; "));
  assert.equal(claude.contract.loops.issue!.maxBudgetUsd, 6);
  assert.deepEqual(claude.contract.loops.issue!.disallowedTools, ["Read(./**/.env)"]);

  c.loops.issue.agentProfiles.copilot.allowedTools = ["Bash(npm run *)"];
  const errors = errorsOf(c);
  assert.ok(errors.some((e) => /agentProfiles\.copilot\.allowedTools.*Claude Code pattern/.test(e)));
});

test("a tool pattern or model that starts with - is refused: it would be read as a flag", () => {
  const c = base();
  Object.assign(c.loops.issue, { allowedTools: ["--dangerously-skip-permissions"], model: "--yolo" });
  const e = errorsOf(c);
  assert.ok(e.some((m) => /allowedTools: "--dangerously-skip-permissions" must not start with "-"/.test(m)));
  assert.ok(e.some((m) => /model must be a non-empty string that doesn't start with "-"/.test(m)));
});
