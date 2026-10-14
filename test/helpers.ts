import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const FIX = join(import.meta.dirname, "fixtures");

/**
 * A fresh git repo (branch main, one commit, a local identity) holding a copy of the fixture target.
 * `gate` replaces the contract's gate command (the real one is riddarhuset2's npm script).
 */
export function gitTarget({
  gate = "true",
  timeoutSeconds,
  stallSeconds,
}: { gate?: string; timeoutSeconds?: number; stallSeconds?: number } = {}): string {
  // realpath: on macOS the temp dir is reached through the /var -> /private/var symlink.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "factory-target-")));
  cpSync(join(FIX, "target"), dir, { recursive: true });
  const contractFile = join(dir, "factory.config.json");
  const c = JSON.parse(readFileSync(contractFile, "utf8"));
  c.loops.issue.gate = gate;
  if (timeoutSeconds !== undefined) c.loops.issue.timeoutSeconds = timeoutSeconds;
  if (stallSeconds !== undefined) c.loops.issue.stallSeconds = stallSeconds;
  writeFileSync(contractFile, JSON.stringify(c, null, 2));
  const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  g("init", "-q", "-b", "main");
  g("config", "user.name", "test");
  g("config", "user.email", "test@example.invalid");
  g("add", "-A");
  g("commit", "-qm", "init");
  return dir;
}

export function gitOut(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

/** True while any process in the group is alive. */
export function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Change a gitTarget's contract and commit it, so preflight still sees a clean tree. */
export function editContract(dir: string, edit: (c: any) => void) {
  const file = join(dir, "factory.config.json");
  const c = JSON.parse(readFileSync(file, "utf8"));
  edit(c);
  writeFileSync(file, JSON.stringify(c, null, 2));
  execFileSync("git", ["commit", "-qam", "contract"], { cwd: dir, stdio: "pipe" });
}

/** A Copilot CLI JSON stream (shapes from 1.0.61) whose final reply is `reply`. */
export function copilotTranscript(dir: string, reply: string, sessionId = "11111111-1111-4111-8111-111111111111"): string {
  const file = join(dir, `copilot-${Math.random().toString(36).slice(2)}.jsonl`);
  const lines = [
    { type: "session.tools_updated", data: { model: "claude-haiku-4.5" } },
    { type: "assistant.turn_start", data: { turnId: "0" } },
    { type: "assistant.message", data: { content: "", toolRequests: [{ toolCallId: "c1", name: "view", arguments: { path: "README.md" } }] } },
    { type: "tool.execution_complete", data: { toolCallId: "c1", success: true, result: { content: "# Readme" } } },
    { type: "assistant.turn_start", data: { turnId: "1" } },
    { type: "assistant.message", data: { content: reply, toolRequests: [] } },
    { type: "result", sessionId, exitCode: 0, usage: { premiumRequests: 0.33, sessionDurationMs: 1200 } },
  ];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}
