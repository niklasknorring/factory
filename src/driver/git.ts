import { execFile } from "node:child_process";

export type GitResult = { ok: true; out: string } | { ok: false; error: string };

/** Run git in `cwd`. Never throws: callers turn failures into reasons a person can read. */
export function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, error: (stderr || err.message).trim() });
      else resolve({ ok: true, out: stdout });
    });
  });
}

/** Paths with uncommitted changes, untracked files included (an agent's `git add -A` would sweep them up). */
export async function dirtyFiles(cwd: string): Promise<GitResult & { files?: string[] }> {
  const r = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (!r.ok) return r;
  const parts = r.out.split("\0").filter(Boolean);
  const files: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    files.push(entry.slice(3));
    // A rename/copy entry is followed by its original path.
    if (entry[0] === "R" || entry[0] === "C") i++;
  }
  return { ...r, files };
}

export async function currentBranch(cwd: string): Promise<GitResult> {
  const r = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return r.ok ? { ok: true, out: r.out.trim() } : r;
}

export async function headCommit(cwd: string): Promise<GitResult> {
  const r = await git(cwd, ["rev-parse", "HEAD"]);
  return r.ok ? { ok: true, out: r.out.trim() } : r;
}

/** Commits made since `from`, oldest first, as "sha subject". */
export async function commitsSince(cwd: string, from: string): Promise<string[]> {
  const r = await git(cwd, ["log", "--reverse", "--format=%h %s", `${from}..HEAD`]);
  return r.ok ? r.out.split("\n").filter(Boolean) : [];
}

/** Stash everything uncommitted, untracked included. Returns the stash message, or null if nothing was dirty. */
export async function stashAll(cwd: string, message: string): Promise<{ stashed: string | null; error?: string }> {
  const dirty = await dirtyFiles(cwd);
  if (!dirty.ok) return { stashed: null, error: dirty.error };
  if (!dirty.files?.length) return { stashed: null };
  const r = await git(cwd, ["stash", "push", "--include-untracked", "-m", message]);
  return r.ok ? { stashed: message } : { stashed: null, error: r.error };
}
