import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TargetContract } from "../core/contract.ts";
import { appendComment, setStatus } from "../core/issue-writer.ts";
import { git } from "./git.ts";

export type IssueEdit = { status?: string; comment?: string };
export type IssueEditResult = { ok: true; commit: string } | { ok: false; error: string };

/**
 * Change an issue's status and/or add a dated comment, then commit only that file with the
 * contract's backlog prefix, so the tree stays clean for the next preflight. Used by the inbox
 * (answers) and triage. Never commits the owner's own edits to the file.
 */
export async function editIssue(
  targetPath: string,
  contract: TargetContract,
  issuePath: string,
  edit: IssueEdit,
  today: string,
  subject: string,
): Promise<IssueEditResult> {
  if (!edit.status && !edit.comment?.trim()) return { ok: false, error: "nothing to change" };
  const dirty = await git(targetPath, ["status", "--porcelain", "--", issuePath]);
  if (!dirty.ok) return { ok: false, error: dirty.error };
  if (dirty.out.trim()) return { ok: false, error: `${issuePath} has uncommitted changes; commit or discard them first` };

  const file = join(targetPath, issuePath);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
    if (edit.status) text = setStatus(text, contract, edit.status, today);
    if (edit.comment?.trim()) text = appendComment(text, contract, edit.comment, today);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  writeFileSync(file, text);
  const commit = await git(targetPath, ["commit", "-q", "-m", `${contract.backlogCommitPrefix} ${subject}`, "--", issuePath]);
  if (!commit.ok) {
    // A half-applied edit must not leave the tree dirty.
    await git(targetPath, ["checkout", "--", issuePath]);
    return { ok: false, error: `committing failed: ${commit.error}` };
  }
  const head = await git(targetPath, ["rev-parse", "--short", "HEAD"]);
  return { ok: true, commit: head.ok ? head.out.trim() : "" };
}
