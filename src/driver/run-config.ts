import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTRACT_FILE } from "../core/contract.ts";
import { setRun, type RunInput } from "../core/run-edit.ts";
import { commitContract, contractIsClean } from "./allow.ts";
import { git } from "./git.ts";

export type RunConfigResult = { ok: true; changed: boolean; commit: string | null } | { ok: false; error: string };

/** Write the contract's `run` block and commit only that file, so the tree stays clean for the next run. */
export async function saveRun(targetPath: string, input: RunInput): Promise<RunConfigResult> {
  const clean = await contractIsClean(targetPath);
  if (!clean.ok) return clean;
  const file = join(targetPath, CONTRACT_FILE);
  const edit = setRun(readFileSync(file, "utf8"), input);
  if (!edit.ok) return edit;
  if (!edit.changed) return { ok: true, changed: false, commit: null };
  writeFileSync(file, edit.text);
  const done = await commitContract(targetPath, "chore(factory): set the command that runs the app");
  if (!done.ok) {
    await git(targetPath, ["checkout", "--", CONTRACT_FILE]);
    return done;
  }
  return { ok: true, changed: true, commit: done.commit };
}
