import { planBacklog, readBacklog } from "../core/backlog.ts";
import { isWorkBranch } from "../core/branches.ts";
import { loadContract } from "../core/contract.ts";
import { currentBranch, dirtyFiles, headCommit } from "./git.ts";

export type PreflightResult =
  | { ok: true; head: string }
  | { ok: false; reasons: string[]; dirty?: string[] };

/**
 * Code checks before an agent touches the target. Every failed check is reported, not just the first.
 * The issue is re-read from disk: the board the click came from may be stale.
 */
export async function preflight(targetPath: string, issuePath: string, branch: string): Promise<PreflightResult> {
  const reasons: string[] = [];
  let dirty: string[] | undefined;

  const contract = loadContract(targetPath);
  if (contract.state !== "valid") {
    reasons.push(contract.state === "missing" ? "factory.config.json is missing" : "factory.config.json is invalid");
  } else {
    const b = readBacklog(targetPath, contract.contract);
    if (!b.ok) reasons.push(...b.errors);
    else {
      const issue = planBacklog(b.issues, contract.contract).issues.find((i) => i.path === issuePath);
      if (!issue) reasons.push(`${issuePath} is no longer in the backlog`);
      else if (issue.pick.state !== "pickable") {
        reasons.push(`${issuePath} can't run any more (${issue.status ?? "no status"}, ${issue.pick.state})`);
      }
    }
  }

  const d = await dirtyFiles(targetPath);
  if (!d.ok) {
    reasons.push(`not a usable git repository: ${d.error}`);
  } else {
    if (d.files!.length > 0) {
      dirty = d.files;
      const n = d.files!.length;
      reasons.push(`the working tree has ${n} uncommitted ${n === 1 ? "file" : "files"}; commit, stash or ignore ${n === 1 ? "it" : "them"} first`);
    }
    const br = await currentBranch(targetPath);
    const allowed = contract.state === "valid" ? isWorkBranch(contract.contract, br.ok ? br.out : "") : br.ok && br.out === branch;
    if (br.ok && !allowed) {
      const more = contract.state === "valid" && contract.contract.workBranches?.length ? ` (or ${contract.contract.workBranches.join(", ")})` : "";
      reasons.push(`on branch "${br.out}", the contract says "${branch}"${more}`);
    }
  }

  const head = await headCommit(targetPath);
  if (!head.ok && d.ok) reasons.push("the repository has no commits yet");

  if (reasons.length > 0) return { ok: false, reasons, ...(dirty ? { dirty } : {}) };
  return { ok: true, head: (head as { out: string }).out };
}
