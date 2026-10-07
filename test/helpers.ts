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
