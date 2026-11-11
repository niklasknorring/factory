/**
 * Work branches: besides its integration branch (`branch`, usually main), a contract may let the
 * factory work on and push branches whose names match `workBranches` (e.g. "feat/*"). Pure
 * functions only; the git side lives in driver/branches.ts.
 */

/** What a person may type as a branch name here: no leading dash, no `..`, no spaces, no refs magic. */
export function validBranchName(name: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) return false;
  if (name.includes("..") || name.includes("//") || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  return !name.split("/").some((part) => part === "" || part.startsWith(".") || part.endsWith(".lock"));
}

/** A pattern is a branch-name prefix plus `*` wildcards (each matching any run of characters). */
export function validBranchPattern(pattern: string): boolean {
  return validBranchName(pattern.replace(/\*/g, "x")) && pattern.includes("/") && pattern !== "*";
}

export function matchesPattern(pattern: string, name: string): boolean {
  const source = pattern
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".+");
  return new RegExp(`^${source}$`).test(name);
}

type BranchRules = { branch: string; workBranches?: string[] };

/** The integration branch, or a branch the contract allows work on. */
export function isWorkBranch(rules: BranchRules, name: string): boolean {
  return name === rules.branch || (rules.workBranches ?? []).some((p) => matchesPattern(p, name));
}
