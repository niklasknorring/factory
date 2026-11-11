import { isWorkBranch, validBranchName } from "../core/branches.ts";
import type { TargetContract } from "../core/contract.ts";
import { currentBranch, dirtyFiles, git } from "./git.ts";

export type BranchesView = {
  /** The checked-out branch ("HEAD" when detached). */
  current: string;
  /** The contract's integration branch. */
  base: string;
  /** The contract's work-branch patterns. */
  patterns: string[];
  /** Local branches the factory may work on, the base first. */
  local: string[];
};

/** The branch a run or push applies to: the checked-out one when allowed, else the integration branch. */
export async function effectiveBranch(path: string, contract: TargetContract): Promise<string> {
  const br = await currentBranch(path);
  return br.ok && isWorkBranch(contract, br.out) ? br.out : contract.branch;
}

export async function branchesView(path: string, contract: TargetContract): Promise<BranchesView> {
  const [cur, list] = await Promise.all([currentBranch(path), git(path, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"])]);
  const all = list.ok ? list.out.split("\n").filter(Boolean) : [];
  const allowed = all.filter((b) => isWorkBranch(contract, b));
  const local = [contract.branch, ...allowed.filter((b) => b !== contract.branch).sort()];
  return { current: cur.ok ? cur.out : "HEAD", base: contract.branch, patterns: contract.workBranches ?? [], local: local.filter((b) => all.includes(b)) };
}

export type SwitchResult = { ok: true; branch: string; created: boolean } | { ok: false; error: string };

/**
 * Check out an allowed branch, or create one from the integration branch. Refuses with uncommitted
 * files so nothing is carried between branches, and never touches a branch it wasn't asked for.
 */
export async function switchBranch(path: string, contract: TargetContract, name: string, create: boolean): Promise<SwitchResult> {
  if (!validBranchName(name)) return { ok: false, error: `"${name}" is not a usable branch name` };
  if (!isWorkBranch(contract, name)) {
    const allowed = [contract.branch, ...(contract.workBranches ?? [])].join(", ");
    return { ok: false, error: `${name} is not a branch the contract allows work on (${allowed})` };
  }
  const d = await dirtyFiles(path);
  if (!d.ok) return { ok: false, error: d.error };
  if (d.files!.length) return { ok: false, error: `${d.files!.length} uncommitted file(s); commit or discard them before switching branches` };

  const exists = await git(path, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
  if (create) {
    if (exists.ok) return { ok: false, error: `${name} already exists; switch to it instead` };
    const base = await git(path, ["rev-parse", "--verify", "--quiet", `refs/heads/${contract.branch}`]);
    if (!base.ok) return { ok: false, error: `the integration branch ${contract.branch} doesn't exist locally, so a new branch can't start from it` };
    const r = await git(path, ["switch", "-q", "-c", name, contract.branch]);
    return r.ok ? { ok: true, branch: name, created: true } : { ok: false, error: r.error };
  }
  if (!exists.ok) return { ok: false, error: `there is no local branch ${name}` };
  const r = await git(path, ["switch", "-q", name]);
  return r.ok ? { ok: true, branch: name, created: false } : { ok: false, error: r.error };
}
