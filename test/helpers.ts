import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const FIX = join(import.meta.dirname, "fixtures");

/** A fresh git repo (branch main, one commit) holding a copy of the fixture target. */
export function gitTarget(): string {
  // realpath: on macOS the temp dir is reached through the /var -> /private/var symlink.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "factory-target-")));
  cpSync(join(FIX, "target"), dir, { recursive: true });
  const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  g("init", "-q", "-b", "main");
  g("add", "-A");
  g("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "init");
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
