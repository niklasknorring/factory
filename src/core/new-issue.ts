import type { TargetContract } from "./contract.ts";
import { segmentRegex } from "./glob.ts";
import { newIssueFiles, parseNewIssues, SLUG, type NewIssue } from "./triage-proposal.ts";

/**
 * New issues written from the UI: the intake chat's proposal and the quick form. Where they go is
 * read from the contract's backlog glob, never assumed: its one wildcard folder segment is the
 * feature, and the file name must match its last segment.
 *
 *   ```factory-intake
 *   { "feature": "ci-failures", "newIssues": [{ "slug": "...", "title": "...", "status": "...", "body": "..." }] }
 *   ```
 */
export type IntakeProposal = { feature: string; newIssues: NewIssue[] };
export type IntakeResult = { ok: true; proposal: IntakeProposal } | { ok: false; errors: string[] };

const BLOCK = /```factory-intake[ \t]*\r?\n([\s\S]*?)\r?\n```/g;

/** null when the reply has no intake block. */
export function parseIntake(text: string, statuses: string[]): IntakeResult | null {
  const blocks = [...text.matchAll(BLOCK)];
  if (blocks.length === 0) return null;
  let raw: any;
  try {
    raw = JSON.parse(blocks.at(-1)![1]!);
  } catch (e) {
    return { ok: false, errors: [`the proposal is not valid JSON: ${(e as Error).message}`] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, errors: ["the proposal must be a JSON object"] };
  const errors: string[] = [];
  if (typeof raw.feature !== "string" || !SLUG.test(raw.feature)) errors.push("feature must be a kebab-case folder name");
  const newIssues = parseNewIssues(raw.newIssues, statuses, errors);
  if (!errors.length && newIssues.length === 0) errors.push("newIssues must hold at least one issue");
  return errors.length ? { ok: false, errors } : { ok: true, proposal: { feature: raw.feature, newIssues } };
}

export type Folder = { ok: true; dir: string } | { ok: false; error: string };

/** The folder (relative, ending in "/") that issues of `feature` live in, from the backlog glob. */
export function issueFolder(contract: TargetContract, feature: string): Folder {
  const segments = contract.backlog.split("/").filter(Boolean);
  const dirs = segments.slice(0, -1);
  const wild = dirs.flatMap((s, i) => (s.includes("*") ? [i] : []));
  if (wild.length > 1) return { ok: false, error: `the backlog pattern "${contract.backlog}" has more than one wildcard folder, so a new issue's folder can't be chosen` };
  if (wild.length === 1) {
    const i = wild[0]!;
    if (!SLUG.test(feature)) return { ok: false, error: "the feature must be a kebab-case folder name" };
    if (!segmentRegex(dirs[i]!).test(feature)) return { ok: false, error: `"${feature}" doesn't match "${dirs[i]}" in the backlog pattern` };
    dirs[i] = feature;
  }
  return { ok: true, dir: dirs.length ? `${dirs.join("/")}/` : "" };
}

export type NewIssuesPlan = { ok: true; dir: string; files: { path: string; text: string }[] } | { ok: false; errors: string[] };

/** What creating `newIssues` in `feature` would write. Pure; `siblings` are the file names already in that folder. */
export function planNewIssues(o: {
  contract: TargetContract;
  feature: string;
  newIssues: NewIssue[];
  today: string;
  siblings: string[];
}): NewIssuesPlan {
  const folder = issueFolder(o.contract, o.feature);
  if (!folder.ok) return { ok: false, errors: [folder.error] };
  const errors: string[] = [];
  const files = newIssueFiles({ dir: folder.dir, contract: o.contract, newIssues: o.newIssues, today: o.today, siblings: o.siblings, errors });
  const last = segmentRegex(o.contract.backlog.split("/").filter(Boolean).at(-1)!);
  for (const f of files) {
    const name = f.path.slice(folder.dir.length);
    if (!last.test(name)) errors.push(`${name} doesn't match the backlog pattern "${o.contract.backlog}"`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, dir: folder.dir, files };
}

/** "Fix the CI's flaky combos test!" → "fix-the-ci-s-flaky-combos-test". */
export function slugOf(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}
