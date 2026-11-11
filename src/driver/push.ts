import type { TargetContract } from "../core/contract.ts";
import { isWorkBranch } from "../core/branches.ts";
import { effectiveBranch } from "./branches.ts";
import { currentBranch, dirtyFiles, git, headCommit } from "./git.ts";
import { runCommand } from "./shell.ts";

/**
 * Pushing a target's branch to its remote, for a contract that opts in with `push`. Never forced:
 * when the remote moved, local commits are rebased onto it first, and a conflict aborts the
 * rebase. The push gate runs on what would actually be pushed.
 */

const NETWORK_MS = 60_000;

const commits = (n: number, adj = "") => `${n} ${adj}${n === 1 ? "commit" : "commits"}`;

export type PushState = {
  remote: string;
  /** The branch pushed: the checked-out one when the contract allows it, else the integration branch. */
  branch: string;
  /** The contract's integration branch; a pull request goes from `branch` into it. */
  base: string;
  /** A GitHub page to open a pull request from `branch` into `base`, once the remote has the branch. */
  prUrl: string | null;
  /** "origin/main". */
  upstream: string;
  head: string | null;
  onBranch: boolean;
  /** Local commits the remote doesn't have, newest first, as "sha subject". */
  ahead: string[];
  /** The remote's commits this branch doesn't have yet, newest first. */
  behind: string[];
  dirty: string[];
  /** The remote branch doesn't exist yet (first push). */
  newBranch: boolean;
  gate: string | null;
  /** Set when the fetch failed; the counts are then as of the last good fetch. */
  fetchError: string | null;
};

export type PushStep = { name: "fetch" | "rebase" | "gate" | "push"; ok: boolean; detail: string };
export type PushResult = { ok: boolean; steps: PushStep[]; pushed: string[]; head: string | null };

export async function fetchRemote(path: string, push: { remote: string }, branch: string): Promise<string | null> {
  const r = await git(path, ["fetch", "--quiet", push.remote, branch], { timeoutMs: NETWORK_MS });
  if (r.ok) return null;
  // A branch the remote doesn't have yet is not a failure: the first push creates it.
  if (/couldn't find remote ref/i.test(r.error)) return null;
  return r.error || `git fetch ${push.remote} timed out`;
}

/** Where the branch stands against its remote, as of the last fetch. Local git only. */
export async function pushState(path: string, contract: TargetContract & { push: { remote: string } }, fetchError: string | null = null): Promise<PushState> {
  const { remote, gate } = contract.push;
  const branch = await effectiveBranch(path, contract);
  const upstream = `${remote}/${branch}`;
  const base = contract.branch;
  const [br, head, dirty, known, baseRef, remoteUrl] = await Promise.all([
    currentBranch(path),
    headCommit(path),
    dirtyFiles(path),
    git(path, ["rev-parse", "--verify", "--quiet", `refs/remotes/${upstream}`]),
    git(path, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${base}`]),
    git(path, ["remote", "get-url", remote]),
  ]);
  const log = async (range: string) => {
    const r = await git(path, ["log", "--format=%h %s", range]);
    return r.ok ? r.out.split("\n").filter(Boolean) : [];
  };
  return {
    remote,
    branch,
    base,
    prUrl: branch !== base && known.ok && remoteUrl.ok ? pullRequestUrl(remoteUrl.out.trim(), base, branch) : null,
    upstream,
    head: head.ok ? head.out : null,
    onBranch: br.ok && br.out === branch && isWorkBranch(contract, br.out),
    // A work branch the remote lacks starts at the integration branch, so only its own commits count.
    ahead: known.ok ? await log(`${upstream}..HEAD`) : branch !== base ? await log(baseRef.ok ? `${remote}/${base}..HEAD` : `${base}..HEAD`) : await log("HEAD"),
    behind: known.ok ? await log(`HEAD..${upstream}`) : [],
    dirty: dirty.files ?? [],
    newBranch: !known.ok,
    gate: gate ?? null,
    fetchError,
  };
}

/** "https://github.com/o/r/compare/main...feat/x?expand=1" for a GitHub remote URL (ssh or https), else null. */
export function pullRequestUrl(remoteUrl: string, base: string, branch: string): string | null {
  const m = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(remoteUrl);
  return m ? `https://github.com/${m[1]}/${m[2]}/compare/${base}...${branch}?expand=1` : null;
}

/** Commit exactly `files` (what the owner was shown) with the owner's message. */
export async function commitFiles(path: string, files: string[], message: string): Promise<{ ok: true; commit: string } | { ok: false; error: string }> {
  const dirty = await dirtyFiles(path);
  if (!dirty.ok) return { ok: false, error: dirty.error };
  const now = dirty.files ?? [];
  if (!files.length) return { ok: false, error: "there is nothing to commit" };
  const gone = files.filter((f) => !now.includes(f));
  if (gone.length) return { ok: false, error: `${gone.join(", ")} no longer has changes; reload and look again` };
  const add = await git(path, ["add", "-A", "--", ...files]);
  if (!add.ok) return { ok: false, error: add.error };
  const commit = await git(path, ["commit", "-q", "-m", message, "--", ...files]);
  if (!commit.ok) {
    await git(path, ["reset", "-q", "--", ...files]);
    return { ok: false, error: `committing failed: ${commit.error}` };
  }
  const head = await git(path, ["rev-parse", "--short", "HEAD"]);
  return { ok: true, commit: head.ok ? head.out.trim() : "" };
}

/**
 * Fetch, rebase onto the remote if it moved, gate, push. Stops at the first failed step; the tree
 * is clean afterwards whatever happened. The caller has checked branch, tree and HEAD.
 */
export async function pushBranch(
  path: string,
  contract: TargetContract & { push: { remote: string; gate?: string } },
  o: { gateTimeoutMs: number },
): Promise<PushResult> {
  const { remote, gate } = contract.push;
  const branch = await effectiveBranch(path, contract);
  const upstream = `${remote}/${branch}`;
  const steps: PushStep[] = [];
  const done = async (ok: boolean): Promise<PushResult> => {
    const h = await headCommit(path);
    return { ok, steps, pushed: ok ? pushed : [], head: h.ok ? h.out : null };
  };
  let pushed: string[] = [];

  const fetchError = await fetchRemote(path, contract.push, branch);
  steps.push({ name: "fetch", ok: !fetchError, detail: fetchError ?? `fetched ${upstream}` });
  if (fetchError) return done(false);

  const s = await pushState(path, contract);
  if (s.behind.length) {
    const r = await git(path, ["rebase", "--quiet", upstream]);
    if (!r.ok) {
      const conflicts = await git(path, ["diff", "--name-only", "--diff-filter=U"]);
      await git(path, ["rebase", "--abort"]);
      const files = conflicts.ok ? conflicts.out.split("\n").filter(Boolean) : [];
      steps.push({
        name: "rebase",
        ok: false,
        detail: `${upstream} has ${commits(s.behind.length, "new ")} that conflict with yours${files.length ? ` in ${files.join(", ")}` : ""}. The rebase was undone; resolve it in git, then push again.`,
      });
      return done(false);
    }
    steps.push({ name: "rebase", ok: true, detail: `put your ${commits(s.ahead.length)} on top of ${commits(s.behind.length, "new ")} from ${upstream}` });
  }

  const after = await pushState(path, contract);
  if (!after.ahead.length) {
    steps.push({ name: "push", ok: true, detail: `nothing to push: ${upstream} already has every commit` });
    return done(true);
  }

  if (gate) {
    const g = await runCommand(gate, path, o.gateTimeoutMs);
    const tail = g.output.trim().split("\n").slice(-25).join("\n");
    const ok = !g.timedOut && g.code === 0;
    steps.push({ name: "gate", ok, detail: g.timedOut ? `${gate} timed out\n${tail}` : `${gate} ${ok ? "passed" : `exited with ${g.code}`}\n${tail}` });
    if (!ok) return done(false);
    // A gate must not leave changes behind; pushing past them would hide what it did.
    const dirty = await dirtyFiles(path);
    if (dirty.files?.length) {
      steps.push({ name: "push", ok: false, detail: `the gate left uncommitted changes (${dirty.files.join(", ")}); nothing was pushed` });
      return done(false);
    }
  }

  const p = await git(path, ["push", "--quiet", remote, `HEAD:refs/heads/${branch}`], { timeoutMs: NETWORK_MS });
  if (!p.ok) {
    const moved = /rejected|non-fast-forward|fetch first/i.test(p.error);
    steps.push({ name: "push", ok: false, detail: moved ? `${upstream} moved while pushing; push again.\n${p.error}` : p.error || "git push timed out" });
    return done(false);
  }
  pushed = after.ahead;
  steps.push({ name: "push", ok: true, detail: `pushed ${commits(after.ahead.length)} to ${upstream}` });
  return done(true);
}
