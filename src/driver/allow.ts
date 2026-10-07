import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addAllowedTool } from "../core/allow.ts";
import { CONTRACT_FILE } from "../core/contract.ts";
import { git } from "./git.ts";

export type AllowResult = { ok: true; changed: boolean; commit: string | null } | { ok: false; error: string };

/**
 * Let `pattern` through in future runs of `loop`: edit the target's contract and commit only that
 * file, so the tree stays clean for the next preflight. Never commits the owner's own edits.
 */
export async function allowTool(targetPath: string, loop: string, pattern: string): Promise<AllowResult> {
  const dirty = await git(targetPath, ["status", "--porcelain", "--", CONTRACT_FILE]);
  if (!dirty.ok) return { ok: false, error: dirty.error };
  if (dirty.out.trim()) {
    return { ok: false, error: `${CONTRACT_FILE} has uncommitted changes; commit or discard them first` };
  }
  const file = join(targetPath, CONTRACT_FILE);
  const edit = addAllowedTool(readFileSync(file, "utf8"), loop, pattern);
  if (!edit.ok) return edit;
  if (!edit.changed) return { ok: true, changed: false, commit: null };

  writeFileSync(file, edit.text);
  const commit = await git(targetPath, ["commit", "-q", "-m", `chore(factory): allow ${pattern} in ${loop} runs`, "--", CONTRACT_FILE]);
  if (!commit.ok) {
    // Put the file back: a half-applied allow must not leave the tree dirty.
    await git(targetPath, ["checkout", "--", CONTRACT_FILE]);
    return { ok: false, error: `committing failed: ${commit.error}` };
  }
  const head = await git(targetPath, ["rev-parse", "--short", "HEAD"]);
  return { ok: true, changed: true, commit: head.ok ? head.out.trim() : null };
}
